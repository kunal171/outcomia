//! Club applications and track progress against a real database.
use super::*;
use crate::auth::User;
use serde_json::Value;

fn key(n: u8) -> String {
    solana_pubkey::Pubkey::from([n; 32]).to_string()
}
struct T {
    pool: PgPool,
    schema: AppSchema,
}
impl T {
    async fn new(pool: PgPool) -> Self {
        let (revisions, _) = broadcast::channel(4);
        let schema = Schema::build(Query::default(), Mutation::default(), Changes)
            .data(ApiState {
                pool: pool.clone(),
                heavy: pool.clone(),
                revisions,
            })
            .limit_depth(8)
            .limit_complexity(2500)
            .finish();
        let t = Self { pool, schema };
        t.sql("UPDATE account_sync SET ready=TRUE,observed_at=NOW()")
            .await;
        for n in 1..=4 {
            t.sql(&format!(
                "INSERT INTO users(wallet_address,verified_at) VALUES('{}',NOW())",
                key(n)
            ))
            .await;
        }
        // Wallet 3 is an active admin, wallet 4 a disabled one.
        for (n, status) in [(3, "active"), (4, "disabled")] {
            t.account(
                "AdminRecord",
                40 + n,
                &format!(
                    r#"{{"authority":"{}","status":{{"{status}":{{}}}}}}"#,
                    key(n)
                ),
            )
            .await;
        }
        t
    }
    async fn sql(&self, s: &str) {
        sqlx::query(sqlx::AssertSqlSafe(s.to_owned()))
            .execute(&self.pool)
            .await
            .unwrap_or_else(|e| panic!("{e}: {s}"));
    }
    async fn account(&self, kind: &str, address: u8, data: &str) {
        self.sql(&format!("INSERT INTO indexed_accounts(commitment,address,account_type,data,raw_base64,lamports,slot,revision) VALUES('confirmed','{}','{kind}','{data}','',0,5,1)", key(address))).await;
    }
    async fn grant(&self, wallet: u8, track: &str) {
        self.account(
            "ClubCreatorGrant",
            100 + wallet,
            &format!(
                r#"{{"wallet":"{}","track":{{"{track}":{{}}}}}}"#,
                key(wallet)
            ),
        )
        .await;
    }
    async fn call(&self, n: u8, origin: bool, method: &str, q: &str) -> Result<Value, String> {
        let user = if n == 0 {
            None
        } else {
            Some(User {
                id: sqlx::query_scalar("SELECT id::text FROM users WHERE wallet_address=$1")
                    .bind(key(n))
                    .fetch_one(&self.pool)
                    .await
                    .unwrap(),
                wallet: Some(key(n)),
                parties: vec![],
                has_passkey: false,
            })
        };
        let r = self
            .schema
            .execute(
                async_graphql::Request::new(q)
                    .data(user)
                    .data(SameOrigin(origin))
                    .data(SignedInWith(method.into())),
            )
            .await;
        match r.errors.first() {
            Some(e) => Err(e.message.clone()),
            None => Ok(r.data.into_json().unwrap()),
        }
    }
    async fn ok(&self, n: u8, q: &str) -> Value {
        self.call(n, true, "solana", q).await.unwrap()
    }
    async fn err(&self, n: u8, q: &str) -> String {
        self.call(n, true, "solana", q).await.unwrap_err()
    }
}
fn apply_with(link: &str, statement: &str) -> String {
    format!("mutation{{submitClubApplication(input:{{track:OFFICIAL,name:\"Acme FC\",link:\"{link}\",statement:\"{statement}\",contact:\"ops@acme.test\"}}){{id status wallet}}}}")
}
fn apply() -> String {
    apply_with(
        "https://acme.test/about",
        "We run the official Acme supporters club.",
    )
}
fn decide(id: &str, approve: bool) -> String {
    format!("mutation{{decideClubApplication(id:\"{id}\",approve:{approve},note:\"n\"){{status decidedBy}}}}")
}
const QUEUE: &str = "{clubApplications{id wallet contact granted}}";
const MINE: &str = "{myClubApplications{id status contact note}}";

#[sqlx::test(migrations = "./migrations")]
#[ignore = "requires isolated PostgreSQL"]
async fn applications_are_private_and_decided_only_by_admins(pool: PgPool) {
    let t = T::new(pool).await;
    assert!(t.call(0, true, "", &apply()).await.is_err());
    assert!(
        t.call(1, false, "solana", &apply()).await.is_err(),
        "cross-site"
    );
    let id = t.ok(1, &apply()).await["submitClubApplication"]["id"]
        .as_str()
        .unwrap()
        .to_owned();
    assert!(t.err(1, &apply()).await.contains("in review"));

    // Only the applicant and active admins read it.
    assert_eq!(
        t.ok(1, MINE).await["myClubApplications"][0]["contact"],
        "ops@acme.test"
    );
    assert_eq!(
        t.ok(2, MINE).await["myClubApplications"],
        serde_json::json!([])
    );
    assert_eq!(
        t.ok(3, QUEUE).await["clubApplications"][0]["wallet"],
        key(1)
    );
    for n in [1, 2, 4] {
        assert!(t.err(n, QUEUE).await.contains("administrator"));
        assert!(t
            .err(n, &decide(&id, false))
            .await
            .contains("administrator"));
        assert!(t
            .err(n, "{qualifiedClubWallets{wallet}}")
            .await
            .contains("administrator"));
    }
    assert!(t.call(0, true, "", QUEUE).await.is_err());
    assert!(
        t.call(3, true, "canton", QUEUE).await.is_err(),
        "Canton session"
    );
    assert!(t
        .call(3, false, "solana", &decide(&id, false))
        .await
        .is_err());

    // A stale index or a deleted record no longer proves the role.
    t.sql("UPDATE account_sync SET observed_at=NOW()-INTERVAL '3 minutes'")
        .await;
    assert!(t.call(3, true, "solana", QUEUE).await.is_err());
    t.sql("UPDATE account_sync SET observed_at=NOW()").await;
    t.sql("UPDATE indexed_accounts SET deleted=TRUE WHERE account_type='AdminRecord'")
        .await;
    assert!(t.call(3, true, "solana", QUEUE).await.is_err());
    t.sql("UPDATE indexed_accounts SET deleted=FALSE WHERE account_type='AdminRecord'")
        .await;

    // Approval follows the on-chain grant, for the same track.
    assert!(t.err(3, &decide(&id, true)).await.contains("not indexed"));
    t.grant(1, "creator").await;
    assert!(t.err(3, &decide(&id, true)).await.contains("not indexed"));
    t.sql("UPDATE indexed_accounts SET data=jsonb_set(data,'{track}','{\"official\":{}}') WHERE account_type='ClubCreatorGrant'").await;
    assert!(t
        .err(3, &decide(&id, false))
        .await
        .contains("already has a grant"));
    assert_eq!(t.ok(3, QUEUE).await["clubApplications"][0]["granted"], true);
    let done = t.ok(3, &decide(&id, true)).await;
    assert_eq!(done["decideClubApplication"]["status"], "approved");
    assert_eq!(done["decideClubApplication"]["decidedBy"], key(3));
    assert!(t
        .err(3, &decide(&id, true))
        .await
        .contains("already decided"));
    assert_eq!(
        t.ok(3, QUEUE).await["clubApplications"],
        serde_json::json!([])
    );
    assert!(t
        .err(3, &decide("not-a-uuid", true))
        .await
        .contains("Unknown"));
}

#[sqlx::test(migrations = "./migrations")]
#[ignore = "requires isolated PostgreSQL"]
async fn applications_are_validated_limited_and_withdrawable(pool: PgPool) {
    let t = T::new(pool).await;
    let why = "A statement that is long enough.";
    for bad in [
        "http://acme.test",
        "javascript:alert(1)",
        "https://good.test@evil.test/",
        "https://localhost",
        "https://a.test/ b",
        "https://a.test/<x>",
    ] {
        assert!(
            t.err(1, &apply_with(bad, why)).await.contains("Links"),
            "{bad}"
        );
    }
    assert!(t
        .err(1, &apply_with("https://a.test", "short"))
        .await
        .contains("20–1,000"));
    let long = "x".repeat(1001);
    assert!(t
        .err(1, &apply_with("https://a.test", &long))
        .await
        .contains("20–1,000"));
    let ok = apply_with("https://youtube.com/@name", why);
    for _ in 0..3 {
        t.ok(1, &ok).await;
        assert_eq!(
            t.ok(1, "mutation{withdrawClubApplication}").await["withdrawClubApplication"],
            true
        );
    }
    assert!(t.err(1, &ok).await.contains("three times"));
    assert_eq!(
        t.ok(1, "mutation{withdrawClubApplication}").await["withdrawClubApplication"],
        false
    );
    // A grant for another track blocks neither decision path forever.
    t.grant(2, "event").await;
    // Two requests at once leave one pending application.
    let (a, b) = tokio::join!(
        t.call(2, true, "solana", &ok),
        t.call(2, true, "solana", &ok)
    );
    assert!(a.is_ok() != b.is_ok());
    let id = t.ok(2, MINE).await["myClubApplications"][0]["id"]
        .as_str()
        .unwrap()
        .to_owned();
    t.ok(3, &decide(&id, false)).await;
    let mine = t.ok(2, MINE).await;
    assert_eq!(mine["myClubApplications"][0]["status"], "rejected");
    assert_eq!(mine["myClubApplications"][0]["note"], "n");
}

/// `markets` resolved binary markets that closed `closed_days` ago. `wallet`
/// buys `fills` YES fills in each at 40 of 100 from wallet 9, one day apart.
async fn seed_markets(t: &T, wallet: u8, first: u8, markets: u8, fills: u32, closed_days: i64) {
    for m in first..first + markets {
        t.account("PredictionMarket", m, &format!(
            r#"{{"collateralMint":"{}","payoutPerContract":"100000000","status":{{"resolved":{{}}}},"finalOutcome":{{"yes":{{}}}},"authority":"{}","closeTs":"0"}}"#,
            key(200), key(8))).await;
        t.sql(&format!("UPDATE indexed_accounts SET data=jsonb_set(data,'{{closeTs}}',to_jsonb((EXTRACT(EPOCH FROM NOW())::bigint-{closed_days}*86400)::text)) WHERE address='{}'", key(m))).await;
        for f in 0..fills {
            let s = format!("t{wallet}-{m}-{f}");
            t.sql(&format!("INSERT INTO chain_transactions(signature,slot,transaction_index,block_time,raw_logs) VALUES('{s}',1,0,EXTRACT(EPOCH FROM NOW())::bigint-({f}*11+1)*86400,'[]')")).await;
            t.sql(&format!("INSERT INTO indexed_trades(execution_id,signature,slot,transaction_index,execution_index,block_time,market,engine,outcome,maker,taker,taker_side,price,quantity,quote_atoms,fee_atoms) SELECT '{s}','{s}',1,0,0,block_time,'{}','SHARED_BINARY','0','{}','{}','bid',40000000,1,40000000,0 FROM chain_transactions WHERE signature='{s}'", key(m), key(9), key(wallet))).await;
        }
    }
}
const P: &str = "{myClubProgress{seasonRank seasonProfit seasonTrades seasonMarkets ageDays activeWeeks trades markets volume decided wins leaderboard activeMember forecaster}}";

#[sqlx::test(migrations = "./migrations")]
#[ignore = "requires isolated PostgreSQL"]
async fn progress_follows_each_track_rule(pool: PgPool) {
    let t = T::new(pool).await;
    assert!(
        t.err(1, P).await.contains("warming"),
        "unknown is not unqualified"
    );
    t.sql("UPDATE history_sync SET ready=TRUE,observed_at=NOW()")
        .await;
    t.account(
        "ClubRulesConfig",
        250,
        &format!(
            r#"{{"depositMint":"{}","depositMintDecimals":6}}"#,
            key(200)
        ),
    )
    .await;
    assert_eq!(t.ok(1, P).await["myClubProgress"], Value::Null);
    assert!(t.call(0, true, "", P).await.is_err());

    // Nine season markets are one short; 18 fills are two short.
    seed_markets(&t, 1, 50, 9, 2, 5).await;
    let p = t.ok(1, P).await["myClubProgress"].clone();
    assert_eq!(
        (p["seasonMarkets"].as_i64(), p["seasonTrades"].as_i64()),
        (Some(9), Some(18))
    );
    assert_eq!(p["seasonProfit"], "1080.00", "18 contracts won 60 each");
    assert_eq!(
        (p["leaderboard"].as_bool(), &p["seasonRank"]),
        (Some(false), &Value::Null)
    );
    seed_markets(&t, 1, 59, 1, 2, 5).await;
    let p = t.ok(1, P).await["myClubProgress"].clone();
    assert_eq!(
        (p["leaderboard"].as_bool(), p["seasonRank"].as_i64()),
        (Some(true), Some(1))
    );
    assert_eq!(p["activeMember"], false);

    // Markets that closed before the season count for accuracy only.
    seed_markets(&t, 2, 60, 29, 4, 40).await;
    let p = t.ok(2, P).await["myClubProgress"].clone();
    assert_eq!(
        (p["seasonMarkets"].as_i64(), p["decided"].as_i64()),
        (Some(0), Some(29))
    );
    assert_eq!(
        (p["leaderboard"].as_bool(), p["forecaster"].as_bool()),
        (Some(false), Some(false))
    );
    assert_eq!(
        (p["ageDays"].as_i64(), p["activeWeeks"].as_i64()),
        (Some(34), Some(3))
    );
    assert_eq!(p["activeMember"], true);
    seed_markets(&t, 2, 89, 1, 1, 40).await;
    assert_eq!(t.ok(2, P).await["myClubProgress"]["forecaster"], true);

    // The losing side qualifies for nothing, and self-trades count for nothing.
    t.sql(&format!(
        "INSERT INTO users(wallet_address,verified_at) VALUES('{}',NOW())",
        key(9)
    ))
    .await;
    let p = t.ok(9, P).await["myClubProgress"].clone();
    assert_eq!(
        (p["leaderboard"].as_bool(), p["forecaster"].as_bool()),
        (Some(false), Some(false))
    );
    t.sql(&format!(
        "UPDATE indexed_trades SET maker=taker WHERE taker='{}'",
        key(1)
    ))
    .await;
    assert_eq!(t.ok(1, P).await["myClubProgress"], Value::Null);
    t.sql(&format!(
        "UPDATE indexed_trades SET maker='{}' WHERE taker='{}'",
        key(9),
        key(1)
    ))
    .await;

    // Admins see qualified wallets until they hold a grant.
    const Q: &str = "{qualifiedClubWallets{wallet}}";
    let rows = t.ok(3, Q).await["qualifiedClubWallets"].clone();
    assert!(rows
        .as_array()
        .unwrap()
        .iter()
        .any(|r| r["wallet"] == key(1)));
    t.grant(1, "leaderboard").await;
    let rows = t.ok(3, Q).await["qualifiedClubWallets"].clone();
    assert!(rows
        .as_array()
        .unwrap()
        .iter()
        .all(|r| r["wallet"] != key(1)));

    // Another token's markets never count.
    t.sql(&format!("UPDATE indexed_accounts SET data=jsonb_set(data,'{{depositMint}}','\"{}\"') WHERE account_type='ClubRulesConfig'", key(201))).await;
    assert_eq!(t.ok(1, P).await["myClubProgress"], Value::Null);
}

#[sqlx::test(migrations = "./migrations")]
#[ignore = "requires isolated PostgreSQL"]
async fn only_the_top_25_seasons_qualify(pool: PgPool) {
    let t = T::new(pool).await;
    t.sql("UPDATE history_sync SET ready=TRUE,observed_at=NOW()")
        .await;
    t.account(
        "ClubRulesConfig",
        250,
        &format!(
            r#"{{"depositMint":"{}","depositMintDecimals":6}}"#,
            key(200)
        ),
    )
    .await;
    seed_markets(&t, 1, 50, 10, 2, 5).await;
    // 25 copies of the wallet's trades, each buying slightly cheaper.
    for n in 0..25 {
        t.sql(&format!("INSERT INTO chain_transactions(signature,slot,transaction_index,block_time,raw_logs) SELECT signature||'-{n}',slot,transaction_index,block_time,raw_logs FROM chain_transactions WHERE signature LIKE 't1-%' AND signature NOT LIKE 't1-%-%-%'")).await;
        t.sql(&format!("INSERT INTO indexed_trades(execution_id,signature,slot,transaction_index,execution_index,block_time,market,engine,outcome,maker,taker,taker_side,price,quantity,quote_atoms,fee_atoms) SELECT execution_id||'-{n}',signature||'-{n}',slot,transaction_index,execution_index,block_time,market,engine,outcome,maker,'{}',taker_side,39000000,1,39000000,0 FROM indexed_trades WHERE taker='{}'", key(120 + n), key(1))).await;
    }
    let p = t.ok(1, P).await["myClubProgress"].clone();
    assert_eq!(
        (p["seasonRank"].as_i64(), p["leaderboard"].as_bool()),
        (Some(26), Some(false))
    );
}

#[test]
fn grant_tracks_decode_to_the_application_keys() {
    let idl: Value =
        serde_json::from_str(include_str!("../../../../app/idl/outcomia.json")).unwrap();
    let variants: Vec<String> = idl["types"]
        .as_array()
        .unwrap()
        .iter()
        .find(|t| t["name"] == "ClubCreatorTrack")
        .unwrap()["type"]["variants"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| crate::account_data::camel(v["name"].as_str().unwrap()))
        .collect();
    for k in ["official", "creator", "event", "graduatedMember", "vouched"] {
        assert!(variants.iter().any(|v| v == k), "{k}");
    }
}
