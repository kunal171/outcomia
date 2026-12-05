//! Document references, gateway reads and Arweave inclusion against a local
//! fake gateway; the archive passes also against a real database.
use super::*;
use axum::{
    extract::Path,
    http::{header, StatusCode},
    response::IntoResponse,
    routing::{get, post},
    Json, Router,
};
use tokio::net::TcpListener;

const GOOD: &[u8] = b"{\"rules\":1}";

fn id(name: &str) -> String {
    format!("{name:A<43}")
}
fn sha(bytes: &[u8]) -> [u8; 32] {
    Sha256::digest(bytes).into()
}

/// Gateways under `/<name>/raw/<id>`: `down` fails, `moved` redirects, any
/// other name serves the fixtures. `/graphql` puts only `good` in a block.
async fn serve() -> String {
    let app = Router::new()
        .route(
            "/{gateway}/raw/{id}",
            get(|Path((gateway, name)): Path<(String, String)>| async move {
                match gateway.as_str() {
                    "down" => return StatusCode::BAD_GATEWAY.into_response(),
                    "moved" => {
                        let to = format!("/up/raw/{name}");
                        return (StatusCode::FOUND, [(header::LOCATION, to)]).into_response();
                    }
                    _ => {}
                }
                if name == id("good") {
                    GOOD.to_vec().into_response()
                } else if name == id("other") {
                    b"other".to_vec().into_response()
                } else if name == id("big") {
                    vec![b' '; MAX_DOCUMENT_BYTES + 1].into_response()
                } else {
                    StatusCode::NOT_FOUND.into_response()
                }
            }),
        )
        .route(
            "/graphql",
            post(|Json(body): Json<Value>| async move {
                let good = id("good");
                let ids = body["variables"]["ids"].as_array().unwrap();
                // Like arweave.net, one unresolvable ID fails the whole query.
                if ids.iter().any(|i| i.as_str() == Some(id("bad").as_str())) {
                    return Json(json!({"data":null,"errors":[{"message":"null value"}]}));
                }
                let edges: Vec<Value> = body["variables"]["ids"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .filter(|i| i.as_str() == Some(good.as_str()))
                    .map(|i| json!({"node":{"id":i,"block":{"height":7,"timestamp":1796483031}}}))
                    .collect();
                Json(json!({"data":{"transactions":{"edges":edges}}}))
            }),
        );
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    format!("http://{address}")
}

fn archive(base: &str, gateways: &[&str]) -> Archive {
    Archive::with(
        gateways.iter().map(|g| format!("{base}/{g}")).collect(),
        format!("{base}/graphql"),
    )
    .unwrap()
}

#[test]
fn sources_cover_markets_and_proposals() {
    let (accounts, instructions) = sources();
    for account in ["PredictionMarket", "MultiOutcomeMarket"] {
        assert!(accounts.iter().any(|a| a == account), "{account}");
    }
    for instruction in [
        "propose_prediction",
        "propose_multi_outcome",
        "propose_club_prediction",
        "propose_club_multi_outcome",
        "initialize_multi_outcome_market",
    ] {
        assert!(
            instructions.iter().any(|i| i == instruction),
            "{instruction}"
        );
    }
    assert!(!instructions.iter().any(|i| i == "place_order"));
}

#[test]
fn references_are_found_at_any_depth() {
    let hash: Vec<u8> = (0..32).collect();
    let market = json!({
        "rulesUri": "ar://rules",
        "rulesHash": hash,
        "proposal": {"evidenceUri": "https://e.com/x", "evidenceHash": hash},
        "terms": {"rulesUri": "", "rulesHash": hash},
        "other": {"evidenceUri": "ar://short", "evidenceHash": [1, 2, 3]},
    });
    let mut found = Vec::new();
    references(&market, &mut found);
    found.sort();
    let found: Vec<_> = found
        .iter()
        .map(|r| (r.reference.as_str(), r.kind))
        .collect();
    assert_eq!(
        found,
        [("ar://rules", "rules"), ("https://e.com/x", "evidence")]
    );
    let mut none = Vec::new();
    references(&json!({"proposal": null, "rulesUri": "ar://x"}), &mut none);
    assert!(none.is_empty());
}

#[test]
fn only_well_formed_arweave_references_are_read() {
    assert_eq!(
        arweave_id(&format!("ar://{}", id("a-_9"))),
        Some(id("a-_9").as_str())
    );
    assert_eq!(arweave_id("ar://short"), None);
    assert_eq!(arweave_id(&format!("ar://{}", id("a/b"))), None);
    assert_eq!(arweave_id("https://arweave.net/x"), None);
    // 43 valid characters, but the last one's unused bits are set.
    assert_eq!(arweave_id(&format!("ar://{}", "e".repeat(43))), None);
    assert_eq!(initial_status(&format!("ar://{}", id("a"))), "pending");
    assert_eq!(
        initial_status(&format!("ar://{}", "r".repeat(43))),
        "invalid"
    );
    assert_eq!(initial_status("https://e.com/x"), "external");
}

#[tokio::test]
async fn reads_stop_at_the_first_matching_copy() {
    let base = serve().await;
    let good = sha(GOOD);
    // A failed gateway and a redirect are skipped.
    assert_eq!(
        archive(&base, &["down", "moved", "up"])
            .read(&id("good"), &good)
            .await,
        Read::Verified(GOOD.to_vec())
    );
    let up = archive(&base, &["up"]);
    assert_eq!(up.read(&id("other"), &good).await, Read::Mismatch);
    assert_eq!(up.read(&id("big"), &good).await, Read::TooLarge);
    assert_eq!(up.read(&id("missing"), &good).await, Read::Unreachable);
    assert_eq!(
        archive(&base, &["down"]).read(&id("good"), &good).await,
        Read::Unreachable
    );
}

#[tokio::test]
async fn inclusion_lists_only_ids_in_a_block() {
    let base = serve().await;
    let archive = archive(&base, &[]);
    let blocks = archive
        .blocks(&[&id("good"), &id("other")])
        .await
        .unwrap()
        .unwrap();
    assert_eq!(blocks.len(), 1);
    assert_eq!(blocks[&id("good")], (7, 1796483031));
    // A GraphQL error is a rejection, not "nothing in a block".
    assert_eq!(
        archive.blocks(&[&id("good"), &id("bad")]).await.unwrap(),
        None
    );
}

#[sqlx::test(migrations = "./migrations")]
#[ignore = "requires isolated PostgreSQL"]
async fn archive_passes_store_confirm_and_warn(pool: PgPool) {
    let base = serve().await;
    let archive = archive(&base, &["down", "up"]);
    let (good, other, big) = (sha(GOOD), sha(b"expected"), sha(b"big"));
    let market = json!({
        "rulesUri": format!("ar://{}", id("good")),
        "rulesHash": good,
        "proposal": {"evidenceUri": "https://e.com/x", "evidenceHash": other},
    });
    let multi = json!({"terms": {"rulesUri": format!("ar://{}", id("big")), "rulesHash": big}});
    for (address, kind, data) in [
        ("m1", "PredictionMarket", market),
        ("m2", "MultiOutcomeMarket", multi),
    ] {
        sqlx::query("INSERT INTO indexed_accounts(commitment,address,account_type,data,raw_base64,lamports,slot,revision) VALUES('finalized',$1,$2,$3,'',0,1,1)")
            .bind(address).bind(kind).bind(data).execute(&pool).await.unwrap();
    }
    sqlx::query("INSERT INTO chain_transactions(signature,slot,transaction_index,raw_logs) VALUES('s',1,0,'[]')")
        .execute(&pool).await.unwrap();
    sqlx::query("INSERT INTO transaction_execution VALUES('s','{}')")
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("INSERT INTO decoded_instructions(signature,execution_index,instruction_name,arguments,accounts) VALUES('s',0,'propose_prediction',$1,'{}')")
        .bind(json!({"outcome": 1, "evidenceUri": format!("ar://{}", id("other")), "evidenceHash": other}))
        .execute(&pool).await.unwrap();

    assert_eq!(discover(&pool).await.unwrap(), 4);
    assert_eq!(discover(&pool).await.unwrap(), 0);
    assert_eq!(fetch_due(&pool, &archive).await.unwrap(), 3);
    let status = |reference: String| {
        let pool = pool.clone();
        async move {
            sqlx::query("SELECT status,content FROM archived_documents WHERE reference=$1")
                .bind(reference)
                .fetch_one(&pool)
                .await
                .map(|row| {
                    (
                        row.get::<String, _>("status"),
                        row.get::<Option<Vec<u8>>, _>("content"),
                    )
                })
                .unwrap()
        }
    };
    assert_eq!(
        status(format!("ar://{}", id("good"))).await,
        ("stored".into(), Some(GOOD.to_vec()))
    );
    assert_eq!(status(format!("ar://{}", id("other"))).await.0, "mismatch");
    assert_eq!(status(format!("ar://{}", id("big"))).await.0, "too_large");
    assert_eq!(status("https://e.com/x".into()).await.0, "external");
    // A failed read waits before it is tried again.
    assert_eq!(fetch_due(&pool, &archive).await.unwrap(), 0);

    // An ID Arweave can't resolve must not hide the others.
    sqlx::query("INSERT INTO archived_documents(reference,sha256,kind,status) VALUES($1,$2,'rules','unreachable')")
        .bind(format!("ar://{}", id("bad")))
        .bind(vec![0u8; 32])
        .execute(&pool)
        .await
        .unwrap();
    assert_eq!(confirm(&pool, &archive).await.unwrap(), 1);
    let height: Option<i64> =
        sqlx::query_scalar("SELECT block_height FROM archived_documents WHERE reference=$1")
            .bind(format!("ar://{}", id("good")))
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(height, Some(7));
    // Checked documents wait 10 minutes.
    assert_eq!(confirm(&pool, &archive).await.unwrap(), 0);

    assert!(warn_overdue(&pool).await.unwrap().is_empty());
    sqlx::query("UPDATE archived_documents SET first_seen=NOW()-INTERVAL '2 days'")
        .execute(&pool)
        .await
        .unwrap();
    let warned = warn_overdue(&pool).await.unwrap();
    assert_eq!(warned.len(), 3, "{warned:?}");
    let has = |name: &str, status: &str| {
        warned
            .iter()
            .any(|w| w.contains(&id(name)) && w.contains(status))
    };
    assert!(has("big", "status=too_large") && has("other", "status=mismatch"));
    assert!(has("bad", "in an Arweave block=false"));
    assert!(warn_overdue(&pool).await.unwrap().is_empty());

    // An ID no upload can have is never sent to a gateway or to GraphQL,
    // whether it is new or was recorded before the check.
    let invalid = format!("ar://{}", "e".repeat(43));
    sqlx::query("INSERT INTO indexed_accounts(commitment,address,account_type,data,raw_base64,lamports,slot,revision) VALUES('finalized','m3','PredictionMarket',$1,'',0,1,1)")
        .bind(json!({"rulesUri": invalid, "rulesHash": good}))
        .execute(&pool).await.unwrap();
    assert_eq!(discover(&pool).await.unwrap(), 1);
    assert_eq!(status(invalid).await.0, "invalid");
    let old = format!("ar://{}", "r".repeat(43));
    sqlx::query("INSERT INTO archived_documents(reference,sha256,kind,status) VALUES($1,$2,'rules','unreachable')")
        .bind(&old)
        .bind(vec![0u8; 32])
        .execute(&pool)
        .await
        .unwrap();
    fetch_due(&pool, &archive).await.unwrap();
    assert_eq!(status(old).await.0, "invalid");
    assert_eq!(confirm(&pool, &archive).await.unwrap(), 0);
}
