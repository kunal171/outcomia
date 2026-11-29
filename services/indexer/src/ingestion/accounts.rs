//! One shared, coalesced scan per commitment, independent of browser count.
use crate::{account_store, shutdown::wait_for_shutdown};
use futures_util::StreamExt;
use serde_json::{json, Value};
use solana_account_decoder_client_types::UiAccountEncoding;
use solana_commitment_config::CommitmentConfig;
use solana_pubkey::Pubkey;
use solana_pubsub_client::nonblocking::pubsub_client::PubsubClient;
use solana_rpc_client::rpc_client::RpcClient;
use solana_rpc_client_api::{
    config::{
        RpcAccountInfoConfig, RpcProgramAccountsConfig, RpcTransactionLogsConfig,
        RpcTransactionLogsFilter,
    },
    request::RpcRequest,
};
use sqlx::PgPool;
use std::{
    error::Error,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::Duration,
};
type Result<T> = std::result::Result<T, Box<dyn Error + Send + Sync>>;
async fn scan(
    client: Arc<RpcClient>,
    pool: &PgPool,
    program: Pubkey,
    commitment: &str,
    reproject: bool,
) -> Result<()> {
    let level = commitment.to_owned();
    let mint_client = Arc::clone(&client);
    let response:Value=tokio::task::spawn_blocking(move || client.send(RpcRequest::GetProgramAccounts,json!([program.to_string(),{"encoding":"base64","commitment":level,"withContext":true}]))).await??;
    let mut snapshot = account_store::parse_snapshot(response, &program.to_string())?;
    verify_missing(&mint_client, pool, program, commitment, &mut snapshot).await?;
    crate::mints::observe(pool, Arc::clone(&mint_client), &snapshot).await?;
    if !snapshot.held.is_empty() {
        eprintln!(
            "Too many accounts; not updating {commitment} {}",
            snapshot.held.join(", ")
        );
    }
    account_store::apply(pool, commitment, snapshot, reproject).await?;
    Ok(())
}
/// Missing accounts looked up for one scan. The rest wait for later scans, so
/// closing many accounts at once can neither stop scans nor flood the RPC.
const MAX_LOOKUPS: usize = 1000;
/// Looks up directly every account a scan leaves out, and keeps those that
/// still exist: some RPC nodes answer whole-program scans from an incomplete
/// index, and an account must not count as closed because of one.
/// Errors: they cannot be looked up at the scan's slot.
async fn verify_missing(
    client: &Arc<RpcClient>,
    pool: &PgPool,
    program: Pubkey,
    commitment: &str,
    snapshot: &mut account_store::Snapshot,
) -> Result<()> {
    let mut missing = account_store::missing(pool, commitment, snapshot).await?;
    if missing.len() > MAX_LOOKUPS {
        snapshot.unverified = missing.split_off(MAX_LOOKUPS).into_iter().collect();
    }
    let mut restored = 0;
    for batch in missing.chunks(100) {
        let mut attempt = 0;
        let response = loop {
            let client = Arc::clone(client);
            let params = json!([batch, {"encoding":"base64","commitment":commitment,"minContextSlot":snapshot.slot}]);
            let result = tokio::task::spawn_blocking(move || {
                client.send::<Value>(RpcRequest::GetMultipleAccounts, params)
            })
            .await?;
            match result {
                Ok(response) => break response,
                // Another node behind the endpoint may still be catching up.
                Err(_) if attempt < 4 => {
                    attempt += 1;
                    tokio::time::sleep(Duration::from_millis(500)).await;
                }
                Err(error) => return Err(error.into()),
            }
        };
        restored += account_store::restore(snapshot, batch, &response, &program.to_string())?;
    }
    if restored > 0 {
        eprintln!("RPC scan left out {restored} open {commitment} accounts; kept them");
    }
    Ok(())
}
async fn watch(ws: String, program: Pubkey, dirty: Arc<AtomicBool>, pool: PgPool) {
    loop {
        let result = async {
            let client = PubsubClient::new(&ws).await?;
            let (mut stream, _unsubscribe) = client
                .program_subscribe(
                    &program,
                    Some(RpcProgramAccountsConfig {
                        account_config: RpcAccountInfoConfig {
                            encoding: Some(UiAccountEncoding::Base64),
                            commitment: Some(CommitmentConfig::confirmed()),
                            ..Default::default()
                        },
                        ..Default::default()
                    }),
                )
                .await?;
            let (mut logs,_unsubscribe_logs)=client.logs_subscribe(RpcTransactionLogsFilter::Mentions(vec![program.to_string()]),RpcTransactionLogsConfig {commitment:Some(CommitmentConfig::confirmed())}).await?;
            dirty.store(true, Ordering::Release);
            loop {
                tokio::select! {
                    value=stream.next()=>{if value.is_none(){break;}dirty.store(true,Ordering::Release);}
                    value=logs.next()=>{
                        let Some(log)=value else {break};
                        sqlx::query("INSERT INTO confirmed_receipts(signature,slot,failed) VALUES($1,$2,$3) ON CONFLICT(signature) DO UPDATE SET slot=EXCLUDED.slot,failed=EXCLUDED.failed,observed_at=NOW()")
                            .bind(&log.value.signature).bind(i64::try_from(log.context.slot)?).bind(log.value.err.is_some()).execute(&pool).await?;
                        sqlx::query("DELETE FROM confirmed_receipts WHERE observed_at<NOW()-INTERVAL '1 day'").execute(&pool).await?;
                        dirty.store(true,Ordering::Release);
                    }
                }
            }
            Ok::<_, Box<dyn Error + Send + Sync>>(())
        }
        .await;
        if let Err(error) = result {
            eprintln!("Account subscription reconnecting: {error}");
        }
        dirty.store(true, Ordering::Release);
        tokio::time::sleep(Duration::from_secs(5)).await;
    }
}
pub async fn verify_identity(pool: &PgPool, client: Arc<RpcClient>, program: Pubkey) -> Result<()> {
    let rpc = Arc::clone(&client);
    let genesis = tokio::task::spawn_blocking(move || rpc.get_genesis_hash()).await??;
    // A provider for another cluster must not populate this devnet database.
    if genesis.to_string() != "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG" {
        return Err("RPC is not Solana devnet".into());
    }
    account_store::bind_identity(pool, &genesis.to_string(), &program.to_string()).await?;
    Ok(())
}
pub async fn run(pool: PgPool, client: Arc<RpcClient>, program: Pubkey, ws: String) -> Result<()> {
    let dirty = Arc::new(AtomicBool::new(true));
    let subscription = tokio::spawn(watch(ws, program, Arc::clone(&dirty), pool.clone()));
    let mut timer = tokio::time::interval(Duration::from_secs(2));
    timer.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    let mut ticks = 0_u64;
    // Until each view's first scan succeeds, also compare decoded data.
    let (mut reproject_confirmed, mut reproject_finalized) = (true, true);
    loop {
        tokio::select! {
            _=wait_for_shutdown()=>{subscription.abort(); return Ok(());}
            _=timer.tick()=>{}
        }
        // Reconcile both views periodically even when the subscription is quiet
        // or has dropped notifications. Never run a scan in a GraphQL resolver.
        let reconcile = ticks.is_multiple_of(15);
        ticks = ticks.wrapping_add(1);
        if dirty.swap(false, Ordering::AcqRel) || reconcile {
            let result = scan(
                Arc::clone(&client),
                &pool,
                program,
                "confirmed",
                reproject_confirmed,
            )
            .await;
            reproject_confirmed &= result.is_err();
            if let Err(error) = result {
                account_store::failed(&pool, "confirmed", &error.to_string()).await;
                dirty.store(true, Ordering::Release);
                eprintln!("Confirmed account scan unavailable: {error}");
            }
        }
        if reconcile {
            let result = scan(
                Arc::clone(&client),
                &pool,
                program,
                "finalized",
                reproject_finalized,
            )
            .await;
            reproject_finalized &= result.is_err();
            if let Err(error) = result {
                account_store::failed(&pool, "finalized", &error.to_string()).await;
                eprintln!("Finalized account scan unavailable: {error}");
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::account_store::tests::account;
    use std::sync::Mutex;

    /// What the fake RPC answers: the scan, and the accounts lookups find.
    #[derive(Default)]
    struct Chain {
        slot: u64,
        scan: Vec<Value>,
        open: Vec<Value>,
        failures: usize,
        lookups: usize,
    }
    async fn rpc(chain: Arc<Mutex<Chain>>) -> Arc<RpcClient> {
        use axum::{routing::post, Json, Router};
        let app = Router::new().route(
            "/",
            post(move |Json(request): Json<Value>| async move {
                let mut chain = chain.lock().unwrap();
                let context = json!({ "slot": chain.slot });
                let reply = |value| Json(json!({"jsonrpc":"2.0","id":request["id"],"result":{"context":context,"value":value}}));
                if request["method"] == "getProgramAccounts" {
                    return reply(json!(chain.scan));
                }
                assert_eq!(request["method"], "getMultipleAccounts");
                assert_eq!(request["params"][1]["minContextSlot"], chain.slot);
                chain.lookups += 1;
                if chain.failures > 0 {
                    chain.failures -= 1;
                    return Json(json!({"jsonrpc":"2.0","id":request["id"],"error":{"code":-32016,"message":"Minimum context slot has not been reached"}}));
                }
                let found: Vec<Value> = request["params"][0]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|key| {
                        chain
                            .open
                            .iter()
                            .find(|a| a["pubkey"] == *key)
                            .map_or(Value::Null, |a| a["account"].clone())
                    })
                    .collect();
                reply(json!(found))
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        Arc::new(RpcClient::new(url))
    }
    fn balances(range: std::ops::Range<u32>, program: &Pubkey) -> Vec<Value> {
        range
            .map(|n| {
                let mut value = account("AssetBalance", n);
                value["account"]["owner"] = json!(program.to_string());
                value
            })
            .collect()
    }
    async fn live(pool: &PgPool) -> i64 {
        sqlx::query_scalar("SELECT COUNT(*) FROM indexed_accounts WHERE NOT deleted")
            .fetch_one(pool)
            .await
            .unwrap()
    }

    #[sqlx::test(migrations = "./migrations")]
    #[ignore = "requires isolated PostgreSQL"]
    async fn accounts_left_out_of_a_scan_close_only_when_gone(pool: PgPool) {
        let program = Pubkey::from([5; 32]);
        let chain = Arc::new(Mutex::new(Chain {
            slot: 10,
            scan: balances(0..250, &program),
            open: balances(0..250, &program),
            ..Default::default()
        }));
        let client = rpc(Arc::clone(&chain)).await;
        let run = || scan(Arc::clone(&client), &pool, program, "confirmed", false);
        run().await.unwrap();
        assert_eq!((live(&pool).await, chain.lock().unwrap().lookups), (250, 0));
        let revision = || async {
            sqlx::query_scalar::<_, i64>(
                "SELECT revision FROM account_sync WHERE commitment='confirmed'",
            )
            .fetch_one(&pool)
            .await
            .unwrap()
        };
        let first = revision().await;

        // An incomplete node leaves out 150 open accounts: nothing changes.
        chain.lock().unwrap().scan = balances(0..100, &program);
        run().await.unwrap();
        assert_eq!((live(&pool).await, revision().await), (250, first));
        assert_eq!(chain.lock().unwrap().lookups, 2);

        // Of the missing, only those that are gone are closed. One address now
        // belongs to another program, which is gone too.
        {
            let mut chain = chain.lock().unwrap();
            chain.open = balances(0..240, &program);
            let mut other = balances(240..241, &program);
            other[0]["account"]["owner"] = json!("11111111111111111111111111111111");
            chain.open.append(&mut other);
        }
        run().await.unwrap();
        assert_eq!((live(&pool).await, revision().await), (240, first + 1));

        // A node that is behind is asked again.
        chain.lock().unwrap().failures = 2;
        run().await.unwrap();
        assert_eq!(live(&pool).await, 240);

        // If they cannot be looked up the scan fails and closes nothing.
        chain.lock().unwrap().failures = 100;
        assert!(run().await.is_err());
        assert_eq!((live(&pool).await, revision().await), (240, first + 1));
    }

    #[sqlx::test(migrations = "./migrations")]
    #[ignore = "requires isolated PostgreSQL"]
    async fn closing_many_accounts_is_worked_off_over_several_scans(pool: PgPool) {
        let program = Pubkey::from([5; 32]);
        let most = MAX_LOOKUPS as u32;
        let chain = Arc::new(Mutex::new(Chain {
            slot: 10,
            scan: balances(0..2 * most + 5, &program),
            ..Default::default()
        }));
        let client = rpc(Arc::clone(&chain)).await;
        let run = || scan(Arc::clone(&client), &pool, program, "confirmed", false);
        run().await.unwrap();
        chain.lock().unwrap().scan = vec![];
        for left in [most + 5, 5, 0] {
            run().await.unwrap();
            assert_eq!(live(&pool).await, i64::from(left));
        }
        assert_eq!(chain.lock().unwrap().lookups, 21);
    }
}
