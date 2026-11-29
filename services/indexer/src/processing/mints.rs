//! Cache immutable classic SPL mint precision once, shared by all readers.
use crate::account_store::Snapshot;
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use solana_rpc_client::rpc_client::RpcClient;
use solana_rpc_client_api::request::RpcRequest;
use sqlx::PgPool;
use std::{collections::BTreeSet, error::Error, sync::Arc};
pub const TOKEN: &str = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
pub async fn observe(
    pool: &PgPool,
    client: Arc<RpcClient>,
    snapshot: &Snapshot,
) -> Result<(), Box<dyn Error + Send + Sync>> {
    let mut keys = BTreeSet::new();
    for row in &snapshot.rows {
        for field in ["mint", "baseMint", "quoteMint", "collateralMint"] {
            if let Some(key) = row.data[field].as_str() {
                if key != "11111111111111111111111111111111" {
                    keys.insert(key.to_owned());
                }
            }
        }
    }
    ensure(pool, client, keys.into_iter().collect(), snapshot.slot).await
}
pub async fn ensure(
    pool: &PgPool,
    client: Arc<RpcClient>,
    keys: Vec<String>,
    min_slot: i64,
) -> Result<(), Box<dyn Error + Send + Sync>> {
    let known: Vec<String> =
        sqlx::query_scalar("SELECT address FROM mint_cache WHERE address=ANY($1)")
            .bind(&keys)
            .fetch_all(pool)
            .await?;
    let known: std::collections::HashSet<_> = known.into_iter().collect();
    let missing: Vec<_> = keys.into_iter().filter(|k| !known.contains(k)).collect();
    for batch in missing.chunks(100) {
        let addresses = batch.to_vec();
        let rpc = Arc::clone(&client);
        let slot = min_slot;
        let response:Value=tokio::task::spawn_blocking(move ||rpc.send(RpcRequest::GetMultipleAccounts,json!([addresses,{"encoding":"base64","commitment":"confirmed","minContextSlot":slot}]))).await??;
        let rows = response["value"]
            .as_array()
            .ok_or("missing mint response")?;
        if rows.len() != batch.len() {
            return Err("incomplete mint response".into());
        }
        for (address, row) in batch.iter().zip(rows) {
            // One unreadable mint is left for the next scan; it must not stop
            // every other account from updating.
            let Some((raw, decimals)) = classic_mint(row) else {
                eprintln!("Mint {address} is missing or unsupported; skipped");
                continue;
            };
            sqlx::query("INSERT INTO mint_cache(address,owner,raw_base64,decimals) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING").bind(address).bind(TOKEN).bind(raw).bind(decimals).execute(pool).await?;
        }
    }
    Ok(())
}
/// A classic SPL mint's encoded data and decimals; `None` if it is not one.
fn classic_mint(row: &Value) -> Option<(&str, i16)> {
    let raw = row["data"][0].as_str()?;
    let bytes = STANDARD.decode(raw).ok()?;
    (row["owner"] == TOKEN && bytes.len() == 82 && bytes[45] == 1)
        .then(|| (raw, i16::from(bytes[44])))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_initialized_classic_mints_are_read() {
        let mint = |owner: &str, size: usize, initialized: u8| {
            let mut bytes = vec![0; size];
            bytes[44] = 6;
            bytes[45] = initialized;
            json!({"owner":owner,"data":[STANDARD.encode(bytes),"base64"]})
        };
        assert_eq!(classic_mint(&mint(TOKEN, 82, 1)).unwrap().1, 6);
        for bad in [
            mint("other", 82, 1),
            mint(TOKEN, 90, 1),
            mint(TOKEN, 82, 0),
            Value::Null,
        ] {
            assert!(classic_mint(&bad).is_none());
        }
    }
}
