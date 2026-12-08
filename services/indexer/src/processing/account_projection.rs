//! A complete contextual scan becomes one atomic, queryable revision.
use crate::account_data::{account_kind, decode_account, IDL_BYTES, IDL_HISTORY};
use base64::{engine::general_purpose::STANDARD, Engine};
use futures_util::TryStreamExt;
use serde_json::Value;
use sha2::{Digest, Sha256};
use solana_pubkey::Pubkey;
use sqlx::{types::Json, PgPool, Row};
use std::{
    collections::{BTreeSet, HashMap, HashSet},
    error::Error,
    io,
    str::FromStr,
};
type Result<T> = std::result::Result<T, Box<dyn Error + Send + Sync>>;

#[derive(Debug)]
pub struct AccountRow {
    pub address: String,
    pub kind: String,
    pub data: Value,
    pub raw: String,
    pub lamports: String,
}
#[derive(Debug)]
pub struct Snapshot {
    pub slot: i64,
    /// Account types left out because there are too many accounts.
    pub held: Vec<String>,
    /// Accounts missing from the scan that were not looked up yet. They stay
    /// as they are until a later scan gets to them.
    pub unverified: HashSet<String>,
    pub rows: Vec<AccountRow>,
}
fn invalid(message: &str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, message)
}
/// Most accounts one scan projects. Past it the largest types are held back,
/// so flooding one type (anyone can create some) leaves the others live.
const MAX_ACCOUNTS: usize = 100_000;
/// Rows written by one statement.
const BATCH: usize = 1000;

/// Types to leave out, largest first, so the rest fit in `most`.
fn held_back(mut counts: Vec<(&'static str, usize)>, most: usize) -> Vec<&'static str> {
    let mut total: usize = counts.iter().map(|(_, count)| count).sum();
    counts.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(b.0)));
    let mut held = vec![];
    for (kind, count) in counts {
        if total <= most {
            break;
        }
        total -= count;
        held.push(kind);
    }
    // In name order, so that a change of size alone is not a change of hold.
    held.sort_unstable();
    held
}
fn kind_of(account: &Value) -> Result<&'static str> {
    if account["data"][1] != "base64" {
        return Err(invalid("unexpected account encoding").into());
    }
    let raw = account["data"][0]
        .as_str()
        .ok_or_else(|| invalid("account data"))?;
    // Twelve base64 characters hold the 8-byte discriminator.
    let start = STANDARD.decode(raw.get(..12).ok_or_else(|| invalid("account data"))?)?;
    Ok(account_kind(&start)?)
}
/// Decodes one program account of an RPC response.
fn account_row(address: &str, account: &Value) -> Result<AccountRow> {
    if account["data"][1] != "base64" {
        return Err(invalid("unexpected account encoding").into());
    }
    let raw = account["data"][0]
        .as_str()
        .ok_or_else(|| invalid("account data"))?;
    let (kind, data) = decode_account(&STANDARD.decode(raw)?)?;
    Ok(AccountRow {
        address: address.to_owned(),
        kind,
        data,
        raw: raw.to_owned(),
        lamports: account["lamports"]
            .as_u64()
            .ok_or_else(|| invalid("account lamports"))?
            .to_string(),
    })
}
/// Stored live accounts a scan does not contain, in address order. Types on
/// hold were not scanned, so they are not missing.
pub async fn missing(pool: &PgPool, commitment: &str, snapshot: &Snapshot) -> Result<Vec<String>> {
    let scanned: HashSet<&str> = snapshot.rows.iter().map(|r| r.address.as_str()).collect();
    let mut stored = sqlx::query("SELECT address FROM indexed_accounts WHERE commitment=$1 AND NOT deleted AND account_type<>ALL($2) ORDER BY address")
        .bind(commitment)
        .bind(&snapshot.held)
        .fetch(pool);
    let mut missing = vec![];
    while let Some(row) = stored.try_next().await? {
        let address: &str = row.get("address");
        if !scanned.contains(address) {
            missing.push(address.to_owned());
        }
    }
    Ok(missing)
}
/// Adds back the accounts of `addresses` that a direct lookup still finds.
/// Returns: how many. Errors: a response that does not cover every address.
pub fn restore(
    snapshot: &mut Snapshot,
    addresses: &[String],
    response: &Value,
    program: &str,
) -> Result<usize> {
    let accounts = response["value"]
        .as_array()
        .filter(|accounts| accounts.len() == addresses.len())
        .ok_or_else(|| invalid("incomplete account lookup"))?;
    let before = snapshot.rows.len();
    for (address, account) in addresses.iter().zip(accounts) {
        // A closed account is null, or belongs to another program by now.
        if account["owner"].as_str() == Some(program) {
            let row = account_row(address, account)?;
            if !snapshot.held.contains(&row.kind) {
                snapshot.rows.push(row);
            }
        }
    }
    Ok(snapshot.rows.len() - before)
}
pub fn parse_snapshot(value: Value, program: &str) -> Result<Snapshot> {
    parse_limited(value, program, MAX_ACCOUNTS)
}
fn parse_limited(mut value: Value, program: &str, most: usize) -> Result<Snapshot> {
    let slot = i64::try_from(
        value
            .pointer("/context/slot")
            .and_then(Value::as_u64)
            .ok_or_else(|| invalid("missing account context slot"))?,
    )?;
    let Some(Value::Array(accounts)) = value.get_mut("value").map(Value::take) else {
        return Err(invalid("missing program accounts").into());
    };
    let held = if accounts.len() > most {
        let mut counts = HashMap::new();
        for record in &accounts {
            *counts.entry(kind_of(&record["account"])?).or_insert(0) += 1;
        }
        held_back(counts.into_iter().collect(), most)
    } else {
        vec![]
    };
    let mut seen = HashSet::new();
    let mut rows = Vec::with_capacity(accounts.len().min(most));
    for record in accounts {
        let address = record["pubkey"]
            .as_str()
            .ok_or_else(|| invalid("account address"))?;
        Pubkey::from_str(address)?;
        if !seen.insert(address.to_owned()) {
            return Err(invalid("duplicate program account").into());
        }
        let account = &record["account"];
        if account["owner"].as_str() != Some(program) || account["executable"] != false {
            return Err(invalid("invalid program account owner").into());
        }
        if !held.is_empty() && held.contains(&kind_of(account)?) {
            continue;
        }
        rows.push(account_row(address, account)?);
    }
    Ok(Snapshot {
        slot,
        held: held.into_iter().map(str::to_owned).collect(),
        unverified: HashSet::new(),
        rows,
    })
}
pub async fn bind_identity(pool: &PgPool, genesis: &str, program: &str) -> Result<()> {
    let hash = format!("{:x}", Sha256::digest(IDL_BYTES.as_bytes()));
    sqlx::query("INSERT INTO indexer_identity(singleton,genesis_hash,program_id,idl_hash) VALUES(TRUE,$1,$2,$3) ON CONFLICT DO NOTHING")
        .bind(genesis).bind(program).bind(&hash).execute(pool).await?;
    let row = sqlx::query(
        "SELECT genesis_hash,program_id,idl_hash FROM indexer_identity WHERE singleton",
    )
    .fetch_one(pool)
    .await?;
    let stored: String = row.get("idl_hash");
    // A database bound to an earlier deployed IDL of the same program moves to
    // the current one: history and unmigrated accounts still decode through
    // IDL_HISTORY, and every account row is re-projected by the next scan.
    if row.get::<String, _>("genesis_hash") == genesis
        && row.get::<String, _>("program_id") == program
        && stored != hash
        && IDL_HISTORY
            .iter()
            .any(|old| format!("{:x}", Sha256::digest(old.as_bytes())) == stored)
    {
        sqlx::query("UPDATE indexer_identity SET idl_hash=$1 WHERE singleton AND idl_hash=$2")
            .bind(&hash)
            .bind(&stored)
            .execute(pool)
            .await?;
        return Ok(());
    }
    if row.get::<String, _>("genesis_hash") != genesis
        || row.get::<String, _>("program_id") != program
        || stored != hash
    {
        return Err(invalid(
            "database network/program/IDL identity mismatch; explicit migration required",
        )
        .into());
    }
    Ok(())
}
/// Stores a scan. With `reproject`, rows whose decoded data differs are
/// rewritten too; the first scan after a start needs it, since a new build can
/// decode the same bytes differently.
pub async fn apply(
    pool: &PgPool,
    commitment: &str,
    snapshot: Snapshot,
    reproject: bool,
) -> Result<i64> {
    let Snapshot {
        slot,
        held,
        unverified,
        rows,
    } = snapshot;
    let mut tx = pool.begin().await?;
    let state =
        sqlx::query("SELECT slot,revision,held FROM account_sync WHERE commitment=$1 FOR UPDATE")
            .bind(commitment)
            .fetch_one(&mut *tx)
            .await?;
    if commitment == "finalized" && slot < state.get::<i64, _>("slot") {
        return Err(invalid("finalized account scan moved backwards").into());
    }
    // Periodic reconciliation usually finds nothing new. Then only record the
    // fresher slot: no new revision, no row rewrites and no notification, so
    // open pages do not refetch everything on every scan.
    let current = state.get::<i64, _>("revision");
    let changes = changes(&mut tx, commitment, &rows, &held, &unverified, reproject).await?;
    if current > 0
        && changes.rows.is_empty()
        && changes.closed.is_empty()
        && state.get::<Vec<String>, _>("held") == held
    {
        sqlx::query("UPDATE account_sync SET slot=GREATEST(slot,$2),observed_at=NOW(),ready=TRUE,last_error=NULL WHERE commitment=$1")
            .bind(commitment)
            .bind(slot)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        return Ok(current);
    }
    let revision = current
        .checked_add(1)
        .ok_or_else(|| invalid("revision overflow"))?;
    for batch in changes.rows.chunks(BATCH) {
        let column = |get: fn(&AccountRow) -> &str| -> Vec<&str> {
            batch.iter().map(|row| get(row)).collect()
        };
        let data: Vec<Json<&Value>> = batch.iter().map(|row| Json(&row.data)).collect();
        sqlx::query("INSERT INTO indexed_accounts(commitment,address,account_type,data,raw_base64,lamports,slot,revision,deleted) SELECT $1,address,kind,data,raw,lamports::numeric,$7,$8,FALSE FROM UNNEST($2::text[],$3::text[],$4::jsonb[],$5::text[],$6::text[]) AS t(address,kind,data,raw,lamports) ON CONFLICT(commitment,address) DO UPDATE SET account_type=EXCLUDED.account_type,data=EXCLUDED.data,raw_base64=EXCLUDED.raw_base64,lamports=EXCLUDED.lamports,slot=EXCLUDED.slot,revision=EXCLUDED.revision,deleted=FALSE")
            .bind(commitment)
            .bind(column(|row| &row.address))
            .bind(column(|row| &row.kind))
            .bind(data)
            .bind(column(|row| &row.raw))
            .bind(column(|row| &row.lamports))
            .bind(slot)
            .bind(revision)
            .execute(&mut *tx)
            .await?;
    }
    // A failed/truncated scan never reaches this function. Absence in a complete
    // bank-context scan can tombstone a closed account without guessing its action.
    for batch in changes.closed.chunks(BATCH) {
        sqlx::query("UPDATE indexed_accounts SET deleted=TRUE,slot=$2,revision=$3 WHERE commitment=$1 AND address=ANY($4)")
            .bind(commitment).bind(slot).bind(revision).bind(batch).execute(&mut *tx).await?;
    }
    sqlx::query("UPDATE account_sync SET slot=$2,revision=$3,observed_at=NOW(),ready=TRUE,last_error=NULL,held=$4 WHERE commitment=$1")
        .bind(commitment).bind(slot).bind(revision).bind(&held).execute(&mut *tx).await?;
    // "confirmed:42|addr,addr" names what changed; an empty or oversized scope
    // is omitted, which clients treat as "anything may have changed".
    let names = changes.scope.into_iter().collect::<Vec<_>>().join(",");
    let payload = if current == 0 || names.is_empty() || names.len() > 6000 {
        format!("{commitment}:{revision}")
    } else {
        format!("{commitment}:{revision}|{names}")
    };
    sqlx::query("SELECT pg_notify('outcomia_revisions',$1)")
        .bind(payload)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(revision)
}
/// What a scan changes. The scope holds each changed or closed account plus
/// the market, owner, wallet, club and authority it names, so pages can ignore
/// changes to other markets.
#[derive(Default)]
struct Changes<'a> {
    rows: Vec<&'a AccountRow>,
    closed: Vec<String>,
    scope: BTreeSet<String>,
}
impl Changes<'_> {
    fn note(&mut self, address: &str, kind: &str, data: &Value) {
        self.scope.insert(address.to_owned());
        // Markets and books also name the protocol admin as `authority`; only
        // an admin record's authority is the wallet it concerns.
        let authority = if kind == "AdminRecord" {
            "authority"
        } else {
            ""
        };
        for field in ["market", "owner", "wallet", "club", authority] {
            if let Some(value) = data.get(field).and_then(Value::as_str) {
                self.scope.insert(value.to_owned());
            }
        }
    }
}
/// Compares a scan with the stored live accounts. Types on hold were not
/// scanned, so their absence says nothing and they stay as they are.
async fn changes<'a>(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    commitment: &str,
    rows: &'a [AccountRow],
    held: &[String],
    unverified: &HashSet<String>,
    reproject: bool,
) -> Result<Changes<'a>> {
    let mut scanned: HashMap<&str, &AccountRow> =
        rows.iter().map(|row| (row.address.as_str(), row)).collect();
    let mut changes = Changes::default();
    {
        // Streamed, and without `data` unless needed: this runs on every scan.
        let mut stored = sqlx::query("SELECT address,raw_base64,lamports::text AS lamports,CASE WHEN $3 THEN data END AS data,CASE WHEN $3 THEN account_type END AS kind FROM indexed_accounts WHERE commitment=$1 AND NOT deleted AND account_type<>ALL($2)")
            .bind(commitment)
            .bind(held)
            .bind(reproject)
            .fetch(&mut **tx);
        while let Some(old) = stored.try_next().await? {
            let address: &str = old.get("address");
            match scanned.get(address) {
                None if unverified.contains(address) => {}
                None => changes.closed.push(address.to_owned()),
                Some(row)
                    if row.raw == old.get::<&str, _>("raw_base64")
                        && row.lamports == old.get::<&str, _>("lamports")
                        && (!reproject
                            || (old.get::<Option<&str>, _>("kind") == Some(row.kind.as_str())
                                && old
                                    .get::<Option<Json<Value>>, _>("data")
                                    .is_some_and(|data| data.0 == row.data))) =>
                {
                    scanned.remove(address);
                }
                Some(_) => {}
            }
        }
    }
    // What is left is new or different.
    for row in scanned.into_values() {
        changes.note(&row.address, &row.kind, &row.data);
        changes.rows.push(row);
    }
    for batch in changes.closed.clone().chunks(BATCH) {
        let closed = sqlx::query("SELECT address,account_type,data FROM indexed_accounts WHERE commitment=$1 AND address=ANY($2)")
            .bind(commitment)
            .bind(batch)
            .fetch_all(&mut **tx)
            .await?;
        for row in closed {
            changes.note(
                row.get("address"),
                row.get("account_type"),
                &row.get::<Json<Value>, _>("data").0,
            );
        }
    }
    Ok(changes)
}

pub async fn failed(pool: &PgPool, commitment: &str, message: &str) {
    let _ = sqlx::query("UPDATE account_sync SET ready=FALSE,last_error=$2 WHERE commitment=$1")
        .bind(commitment)
        .bind({
            let _ = message;
            "Account ingestion is unavailable; reconnecting"
        })
        .execute(pool)
        .await;
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    fn row(n: u8) -> AccountRow {
        AccountRow {
            address: bs58::encode([n; 32]).into_string(),
            kind: "AssetBalance".into(),
            data: serde_json::json!({"owner":"owner","free":u64::MAX.to_string()}),
            raw: "AQ==".into(),
            lamports: u64::MAX.to_string(),
        }
    }
    #[sqlx::test(migrations = "./migrations")]
    #[ignore = "requires isolated PostgreSQL"]
    async fn upgrades_database_bound_to_december_six_devnet_idl(pool: PgPool) {
        let deployed = "8e997c8f7657c3b726767f4f82c90d08f6132e39c90a6dcce1c25ed14ef9a879";
        sqlx::query("INSERT INTO indexer_identity(genesis_hash,program_id,idl_hash) VALUES('devnet','program',$1)")
            .bind(deployed).execute(&pool).await.unwrap();

        bind_identity(&pool, "devnet", "program").await.unwrap();
        let current: String = sqlx::query_scalar("SELECT idl_hash FROM indexer_identity")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(
            current,
            format!("{:x}", Sha256::digest(IDL_BYTES.as_bytes()))
        );
    }

    #[test]
    fn rejects_unknown_context_or_incomplete_data() {
        assert!(parse_snapshot(serde_json::json!({"value":[]}), "program").is_err());
        assert!(parse_snapshot(
            serde_json::json!({"context":{"slot":1},"value":[{"pubkey":"bad"}]}),
            "program"
        )
        .is_err());
    }
    #[test]
    fn the_largest_types_are_held_back_until_the_rest_fit() {
        let counts = vec![
            ("Order", 20),
            ("AssetBalance", 90),
            ("Market", 5),
            ("Club", 5),
        ];
        assert!(held_back(counts.clone(), 120).is_empty());
        assert_eq!(held_back(counts.clone(), 119), ["AssetBalance"]);
        assert_eq!(held_back(counts, 29), ["AssetBalance", "Order"]);
    }
    pub(crate) fn account(kind: &str, n: u32) -> Value {
        let idl = crate::account_data::idl();
        let definition = idl["accounts"].as_array().unwrap();
        let definition = definition.iter().find(|a| a["name"] == kind).unwrap();
        let mut raw: Vec<u8> = serde_json::from_value(definition["discriminator"].clone()).unwrap();
        raw.resize(400, 0);
        let mut address = [7; 32];
        address[..4].copy_from_slice(&n.to_le_bytes());
        address[4] = kind.len() as u8;
        serde_json::json!({"pubkey":bs58::encode(address).into_string(),"account":{
            "owner":"program","executable":false,"lamports":1,"data":[STANDARD.encode(raw),"base64"]}})
    }
    fn scan(slot: u64, kinds: &[(&str, u32)]) -> Value {
        let accounts: Vec<_> = kinds
            .iter()
            .flat_map(|(kind, count)| (0..*count).map(|n| account(kind, n)))
            .collect();
        serde_json::json!({"context":{"slot":slot},"value":accounts})
    }
    #[sqlx::test(migrations = "./migrations")]
    #[ignore = "requires isolated PostgreSQL"]
    async fn flooding_one_type_leaves_the_others_live(pool: PgPool) {
        let live = || async {
            sqlx::query_as::<_, (String, i64)>("SELECT account_type,COUNT(*) FROM indexed_accounts WHERE NOT deleted GROUP BY 1 ORDER BY 1")
                .fetch_all(&pool).await.unwrap()
        };
        let store = |value: Value| {
            let pool = pool.clone();
            async move {
                let snapshot = parse_limited(value, "program", 10).unwrap();
                apply(&pool, "confirmed", snapshot, false).await.unwrap()
            }
        };
        store(scan(1, &[("AssetBalance", 3), ("Club", 1)])).await;
        // Eight balances more than fit: they are held, clubs still update, and
        // the balances already stored are not taken for closed.
        store(scan(2, &[("AssetBalance", 11), ("Club", 2)])).await;
        assert_eq!(
            live().await,
            [("AssetBalance".into(), 3), ("Club".into(), 2)]
        );
        let held: Vec<String> =
            sqlx::query_scalar("SELECT held FROM account_sync WHERE commitment='confirmed'")
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(held, ["AssetBalance"]);
        // The hold ends by itself, and closed accounts are noticed again.
        store(scan(3, &[("AssetBalance", 2), ("Club", 2)])).await;
        assert_eq!(
            live().await,
            [("AssetBalance".into(), 2), ("Club".into(), 2)]
        );
        let synced: (bool, Vec<String>) =
            sqlx::query_as("SELECT ready,held FROM account_sync WHERE commitment='confirmed'")
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(synced, (true, vec![]));
    }
    #[sqlx::test(migrations = "./migrations")]
    #[ignore = "requires isolated PostgreSQL"]
    async fn more_than_fifty_thousand_accounts_are_stored(pool: PgPool) {
        let value = scan(1, &[("AssetBalance", 60_000), ("Club", 1)]);
        let snapshot = parse_snapshot(value, "program").unwrap();
        assert!(snapshot.held.is_empty());
        apply(&pool, "confirmed", snapshot, true).await.unwrap();
        let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM indexed_accounts")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(count, 60_001);
    }
    #[sqlx::test(migrations = "./migrations")]
    #[ignore = "requires isolated PostgreSQL"]
    async fn only_changed_rows_are_written_and_a_start_reprojects(pool: PgPool) {
        let snapshot = |slot| Snapshot {
            slot,
            held: vec![],
            unverified: HashSet::new(),
            rows: vec![row(1), row(2)],
        };
        assert_eq!(
            apply(&pool, "confirmed", snapshot(1), true).await.unwrap(),
            1
        );
        assert_eq!(
            apply(&pool, "confirmed", snapshot(2), true).await.unwrap(),
            1
        );
        let mut changed = snapshot(3);
        changed.rows[0].lamports = "7".into();
        assert_eq!(apply(&pool, "confirmed", changed, false).await.unwrap(), 2);
        let written: Vec<String> =
            sqlx::query_scalar("SELECT address FROM indexed_accounts WHERE revision=2")
                .fetch_all(&pool)
                .await
                .unwrap();
        assert_eq!(written, [row(1).address]);
        // An older build decoded these bytes differently.
        sqlx::query("UPDATE indexed_accounts SET data='{}',lamports=$1::text::numeric")
            .bind(row(1).lamports)
            .execute(&pool)
            .await
            .unwrap();
        assert_eq!(
            apply(&pool, "confirmed", snapshot(4), false).await.unwrap(),
            2
        );
        assert_eq!(
            apply(&pool, "confirmed", snapshot(5), true).await.unwrap(),
            3
        );
        let stale: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM indexed_accounts WHERE data='{}'")
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(stale, 0);
    }
    #[sqlx::test(migrations = "./migrations")]
    #[ignore = "requires isolated PostgreSQL"]
    async fn revisions_close_missing_accounts_and_keep_commitments_separate(pool: PgPool) {
        apply(
            &pool,
            "confirmed",
            Snapshot {
                slot: 20,
                held: vec![],
                unverified: HashSet::new(),
                rows: vec![row(1), row(2)],
            },
            true,
        )
        .await
        .unwrap();
        apply(
            &pool,
            "finalized",
            Snapshot {
                slot: 15,
                held: vec![],
                unverified: HashSet::new(),
                rows: vec![row(1)],
            },
            true,
        )
        .await
        .unwrap();
        apply(
            &pool,
            "confirmed",
            Snapshot {
                slot: 19,
                held: vec![],
                unverified: HashSet::new(),
                rows: vec![row(2)],
            },
            true,
        )
        .await
        .unwrap();
        let rows: Vec<(String, bool)> = sqlx::query_as(
            "SELECT commitment,deleted FROM indexed_accounts WHERE address=$1 ORDER BY commitment",
        )
        .bind(row(1).address)
        .fetch_all(&pool)
        .await
        .unwrap();
        assert_eq!(
            rows,
            vec![("confirmed".into(), true), ("finalized".into(), false)]
        );
        assert!(apply(
            &pool,
            "finalized",
            Snapshot {
                slot: 14,
                held: vec![],
                unverified: HashSet::new(),
                rows: vec![]
            },
            true
        )
        .await
        .is_err());
        assert_eq!(
            sqlx::query_scalar::<_, String>("SELECT lamports::text FROM indexed_accounts LIMIT 1")
                .fetch_one(&pool)
                .await
                .unwrap(),
            u64::MAX.to_string()
        );
        bind_identity(&pool, "devnet", "program").await.unwrap();
        assert!(bind_identity(&pool, "other", "program").await.is_err());
    }
}
