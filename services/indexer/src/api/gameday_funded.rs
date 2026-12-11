//! Record only wallet-funded entries and project match state from Solana.
use crate::auth::{self, AuthError, Result, User};
use axum::http::StatusCode;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use sqlx::{PgPool, Postgres, Transaction};

const PENDING: AuthError = AuthError(
    StatusCode::CONFLICT,
    "Waiting for the funded entry to be indexed",
);
const INVALID: AuthError = AuthError(
    StatusCode::BAD_REQUEST,
    "This wallet entry does not match the team",
);

/// Account data comes from the existing verified program-account snapshot.
pub(super) async fn account(
    tx: &mut Transaction<'_, Postgres>,
    address: &str,
    kind: &str,
) -> Result<Value> {
    sqlx::query_scalar(
        "SELECT a.data FROM indexed_accounts a JOIN account_sync s USING (commitment)
         WHERE a.commitment='finalized' AND a.address=$1 AND a.account_type=$2
           AND NOT a.deleted AND s.ready AND s.observed_at > now()-interval '2 minutes'",
    )
    .bind(address)
    .bind(kind)
    .fetch_optional(&mut **tx)
    .await?
    .ok_or(PENDING)
}

pub(super) fn lineup_hash(name: &str, players: &[String], captain: &str) -> Value {
    let mut ids = players.to_vec();
    ids.sort_unstable();
    let bytes = json!(["outcomia:gameday:lineup:v1", name, ids, captain]).to_string();
    json!(Sha256::digest(bytes).as_slice())
}

fn roster_hash(starters: &Value) -> Value {
    let rows: Vec<Value> = starters
        .as_array()
        .into_iter()
        .flatten()
        .map(|p| json!([p["id"], p["name"], p["number"], p["position"], p["club"]]))
        .collect();
    let bytes = json!(["outcomia:gameday:roster:v1", rows]).to_string();
    json!(Sha256::digest(bytes).as_slice())
}

pub(super) async fn verify_fixture(
    tx: &mut Transaction<'_, Postgres>,
    address: &str,
    fixture_id: &str,
    starters: &Value,
    kickoff: i64,
) -> Result<()> {
    let fixture = account(tx, address, "GameDayFixture").await?;
    let id = Sha256::digest(format!("outcomia:gameday:fixture:v1:{fixture_id}"));
    let mut positions = [0u32; 4];
    for (index, player) in starters.as_array().into_iter().flatten().enumerate() {
        let position = match player["position"].as_str() {
            Some("GK") => 0,
            Some("DEF") => 1,
            Some("MID") => 2,
            Some("FWD") => 3,
            _ => return Err(INVALID),
        };
        positions[position] |= 1 << index;
    }
    if fixture["fixtureId"] != json!(id.as_slice())
        || fixture["rosterHash"] != roster_hash(starters)
        || fixture["positions"] != json!(positions)
        || fixture["kickoff"] != kickoff.to_string()
    {
        return Err(INVALID);
    }
    Ok(())
}

#[allow(clippy::too_many_arguments)]
pub(super) async fn verify_entry(
    tx: &mut Transaction<'_, Postgres>,
    user: &User,
    paid_fixture: &str,
    paid_entry: &str,
    tier: &str,
    hash: Value,
    lineup: u32,
    captain: usize,
    invitee: Option<&str>,
    auto_match: bool,
) -> Result<()> {
    let wallet = user.wallet.as_deref().ok_or_else(auth::signed_out)?;
    let entry = account(tx, paid_entry, "GameDayEntry").await?;
    if !matches!(tier, "ten" | "fifty" | "hundred")
        || entry["owner"] != wallet
        || entry["fixture"] != paid_fixture
        || entry["tier"].get(tier).is_none()
        || entry["lineupHash"] != hash
        || entry["lineup"] != lineup
        || entry["captain"] != captain
        || entry["invitee"] != json!(invitee)
        || entry["autoMatch"] != auto_match
        || entry["refunded"] != false
    {
        return Err(INVALID);
    }
    Ok(())
}

/// Mirror finalized reciprocal links only. The free contest worker never
/// changes a funded fixture, and an indexer restart can catch up from accounts.
pub(super) async fn reconcile(pool: &PgPool) -> Result<()> {
    sqlx::query(
        "WITH pairs AS (
           SELECT a.id AS first, b.id AS second
           FROM indexed_accounts m
           JOIN gameday_teams a ON a.paid_entry=m.data->>'left'
           JOIN gameday_teams b ON b.paid_entry=m.data->>'right' AND a.fixture=b.fixture
           WHERE m.commitment='finalized' AND m.account_type='GameDayMatch' AND NOT m.deleted
             AND a.status='waiting' AND b.status='waiting'
         ), links AS (
           SELECT first AS team, second AS other FROM pairs
           UNION ALL SELECT second, first FROM pairs
         )
         UPDATE gameday_teams t SET status='matched', opponent=links.other
         FROM links WHERE t.id=links.team AND t.status='waiting'",
    )
    .execute(pool)
    .await?;
    sqlx::query(
        "UPDATE gameday_teams t SET status='expired'
         FROM indexed_accounts a WHERE a.commitment='finalized' AND a.account_type='GameDayEntry'
           AND a.address=t.paid_entry AND NOT a.deleted AND a.data->>'refunded'='true'
           AND t.status='waiting'",
    )
    .execute(pool)
    .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[sqlx::test(migrations = "./migrations")]
    #[ignore = "requires isolated PostgreSQL"]
    async fn verifies_finalized_wallet_binding_and_lineup(pool: PgPool) {
        let user = User {
            id: "local-test".into(),
            wallet: Some("owner-wallet".into()),
            parties: vec![],
                has_passkey: false,
        };
        let ids = vec!["p2".into(), "p1".into()];
        let hash = lineup_hash("My team", &ids, "p1");
        let proof = json!({
            "owner":"owner-wallet", "fixture":"fixture-pda", "tier":{"ten":{}},
            "lineupHash":hash, "lineup":3, "captain":0, "autoMatch":true,
            "invitee":null, "refunded":false
        });
        sqlx::query(
            "UPDATE account_sync SET ready=true, observed_at=now() WHERE commitment='finalized'",
        )
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO indexed_accounts(commitment,address,account_type,data,raw_base64,lamports,slot,revision)
             VALUES($1,'entry-pda','GameDayEntry',$2,'',1,1,1)",
        ).bind("confirmed").bind(proof.clone()).execute(&pool).await.unwrap();
        let mut tx = pool.begin().await.unwrap();
        assert!(verify_entry(
            &mut tx,
            &user,
            "fixture-pda",
            "entry-pda",
            "ten",
            hash.clone(),
            3,
            0,
            None,
            true
        )
        .await
        .is_err());
        sqlx::query("UPDATE indexed_accounts SET commitment='finalized' WHERE address='entry-pda'")
            .execute(&mut *tx)
            .await
            .unwrap();
        assert!(verify_entry(
            &mut tx,
            &user,
            "fixture-pda",
            "entry-pda",
            "ten",
            hash.clone(),
            3,
            0,
            None,
            true
        )
        .await
        .is_ok());
        assert!(verify_entry(
            &mut tx,
            &user,
            "fixture-pda",
            "entry-pda",
            "fifty",
            hash.clone(),
            3,
            0,
            None,
            true
        )
        .await
        .is_err());
        assert!(verify_entry(
            &mut tx,
            &user,
            "fixture-pda",
            "entry-pda",
            "ten",
            hash.clone(),
            5,
            0,
            None,
            true
        )
        .await
        .is_err());
        assert!(verify_entry(
            &mut tx,
            &user,
            "fixture-pda",
            "entry-pda",
            "ten",
            hash,
            3,
            1,
            None,
            true
        )
        .await
        .is_err());
    }
}
