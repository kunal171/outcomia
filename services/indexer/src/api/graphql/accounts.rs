use crate::account_data;
use crate::api::ApiState;
use async_graphql::{Context, Json as GqlJson, Object};
use async_graphql::{InputObject, SimpleObject};
use serde_json::Value;
use sqlx::Row;
use sqlx::{Postgres, QueryBuilder};
#[derive(SimpleObject)]
pub struct SyncInfo {
    pub commitment: String,
    pub slot: String,
    pub revision: String,
    pub ready: bool,
    pub observed_at: Option<String>,
    pub error: Option<String>,
    /// Account types the index cannot currently update.
    #[graphql(skip)]
    held: Vec<String>,
}
const STALE: &str = "Account index is warming or stale";
/// Most accounts one book snapshot returns for each of its orders and levels.
const BOOK_ROWS: usize = 2000;
/// The market types `marketsWithMetadata` pages.
const MARKET_TYPES: [&str; 2] = ["PredictionMarket", "MultiOutcomeMarket"];
/// A book snapshot is stale while any of these types is held.
const BOOK_TYPES: [&str; 3] = ["SharedBook", "SharedOrder", "SharedPriceLevel"];
#[derive(SimpleObject)]
pub struct IndexedAccount {
    pub address: String,
    pub account_type: String,
    pub data: GqlJson<Value>,
    pub raw_base64: String,
    pub lamports: String,
    pub slot: String,
    pub revision: String,
}
#[derive(SimpleObject)]
pub struct AccountPage {
    pub nodes: Vec<IndexedAccount>,
    pub sync: SyncInfo,
    pub has_next_page: bool,
    pub end_cursor: Option<String>,
}

/// A market and its `MarketMetadata` account, when one is indexed.
#[derive(SimpleObject)]
pub struct MarketWithMetadata {
    pub market: IndexedAccount,
    pub metadata: Option<IndexedAccount>,
}

#[derive(SimpleObject)]
pub struct MarketWithMetadataPage {
    pub nodes: Vec<MarketWithMetadata>,
    pub sync: SyncInfo,
    pub has_next_page: bool,
    pub end_cursor: Option<String>,
}

#[derive(SimpleObject)]
pub struct SharedBookSnapshot {
    /// The SharedBook account at the address, or null if there is none.
    pub book: Option<IndexedAccount>,
    pub orders: Vec<IndexedAccount>,
    pub levels: Vec<IndexedAccount>,
    pub sync: SyncInfo,
}
#[derive(InputObject, Clone)]
pub struct Memcmp {
    pub offset: i32,
    pub bytes: String,
}
pub(super) fn commitment(value: Option<String>) -> async_graphql::Result<String> {
    let value = value.unwrap_or_else(|| "confirmed".into());
    if !matches!(value.as_str(), "confirmed" | "finalized") {
        return Err("Use confirmed or finalized commitment".into());
    }
    Ok(value)
}
async fn sync(conn: &mut sqlx::PgConnection, level: &str) -> async_graphql::Result<SyncInfo> {
    let row=sqlx::query("SELECT *, (EXTRACT(EPOCH FROM observed_at)::bigint)::text AS observed, ready AND observed_at>NOW()-INTERVAL '90 seconds' AS fresh FROM account_sync WHERE commitment=$1").bind(level).fetch_one(conn).await?;
    Ok(SyncInfo {
        commitment: level.into(),
        slot: row.get::<i64, _>("slot").to_string(),
        revision: row.get::<i64, _>("revision").to_string(),
        ready: row.get("fresh"),
        observed_at: row.get("observed"),
        error: row.get("last_error"),
        held: row.get("held"),
    })
}
fn account(row: sqlx::postgres::PgRow) -> IndexedAccount {
    IndexedAccount {
        address: row.get("address"),
        account_type: row.get("account_type"),
        data: GqlJson(row.get("data")),
        raw_base64: row.get("raw_base64"),
        lamports: row.get("atoms"),
        slot: row.get::<i64, _>("slot").to_string(),
        revision: row.get::<i64, _>("revision").to_string(),
    }
}

/// Maps a market joined to its metadata. The `md_` columns are NULL when no
/// metadata row matches, which makes `metadata` null.
fn market_with_metadata(row: sqlx::postgres::PgRow) -> MarketWithMetadata {
    let metadata = row
        .get::<Option<String>, _>("md_address")
        .map(|address| IndexedAccount {
            address,
            account_type: row.get("md_account_type"),
            data: GqlJson(row.get("md_data")),
            raw_base64: row.get("md_raw_base64"),
            lamports: row.get("md_atoms"),
            slot: row.get::<i64, _>("md_slot").to_string(),
            revision: row.get::<i64, _>("md_revision").to_string(),
        });
    MarketWithMetadata {
        market: account(row),
        metadata,
    }
}

/// A book address as the canonical base58 key the index stores.
fn book_key(book: &str) -> async_graphql::Result<String> {
    if book.len() > 64 {
        return Err("Invalid book address".into());
    }
    match bs58::decode(book).into_vec() {
        Ok(bytes) if bytes.len() == 32 => Ok(bs58::encode(bytes).into_string()),
        _ => Err("Invalid book address".into()),
    }
}

/// Accounts of `account_type` whose pubkey at `offset` is `book`. The index
/// stores that pubkey under a named field, so this is an index lookup.
async fn book_members(
    conn: &mut sqlx::PgConnection,
    level: &str,
    account_type: &str,
    offset: i32,
    book: &str,
) -> async_graphql::Result<Vec<IndexedAccount>> {
    let field = account_data::indexed_filter_field(account_type, offset, 32)
        .ok_or("Shared book layout is not indexed")?;
    let mut sql = QueryBuilder::<Postgres>::new(
        "SELECT *,lamports::text AS atoms FROM indexed_accounts WHERE NOT deleted AND commitment=",
    );
    sql.push_bind(level.to_owned())
        .push(" AND account_type=")
        .push_bind(account_type.to_owned())
        .push(format!(" AND data->>'{field}'="))
        .push_bind(book.to_owned())
        .push(" ORDER BY address LIMIT ")
        .push_bind(BOOK_ROWS as i64 + 1);
    let rows = sql.build().fetch_all(conn).await?;
    if rows.len() > BOOK_ROWS {
        return Err("Book too large; use paginated accounts".into());
    }
    Ok(rows.into_iter().map(account).collect())
}

#[derive(Default)]
pub struct AccountsQuery;
#[Object]
impl AccountsQuery {
    #[graphql(complexity = "50 + child_complexity")]
    async fn sync_status(
        &self,
        ctx: &Context<'_>,
        commitment: Option<String>,
    ) -> async_graphql::Result<SyncInfo> {
        let state = ctx.data::<ApiState>()?;
        let mut conn = state.pool.acquire().await?;
        sync(&mut conn, &self::commitment(commitment)?).await
    }

    #[graphql(complexity = "100 + 10 * child_complexity")]
    async fn account(
        &self,
        ctx: &Context<'_>,
        address: String,
        commitment: Option<String>,
    ) -> async_graphql::Result<Option<IndexedAccount>> {
        if address.len() > 64 {
            return Err("Invalid account address".into());
        }
        let state = ctx.data::<ApiState>()?;
        let level = self::commitment(commitment)?;
        let mut tx = state.pool.begin().await?;
        sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
            .execute(&mut *tx)
            .await?;
        let status = sync(&mut tx, &level).await?;
        if !status.ready {
            return Err(STALE.into());
        }
        let row=sqlx::query("SELECT *,lamports::text AS atoms FROM indexed_accounts WHERE commitment=$1 AND address=$2 AND NOT deleted").bind(level).bind(address).fetch_optional(&mut *tx).await?;
        tx.commit().await?;
        let found = row.map(account);
        // While a type is on hold its rows are old, and a missing address may
        // just not have been scanned.
        let held = &status.held;
        if !held.is_empty()
            && found
                .as_ref()
                .is_none_or(|a| held.contains(&a.account_type))
        {
            return Err(STALE.into());
        }
        Ok(found)
    }

    // Independent GraphQL filters are part of the public query contract.
    #[allow(clippy::too_many_arguments)]
    #[graphql(complexity = "500 + 100 * child_complexity")]
    async fn accounts(
        &self,
        ctx: &Context<'_>,
        account_type: String,
        filters: Option<Vec<Memcmp>>,
        after: Option<String>,
        first: Option<i32>,
        commitment: Option<String>,
        revision: Option<String>,
    ) -> async_graphql::Result<AccountPage> {
        if !account_data::idl()["accounts"]
            .as_array()
            .unwrap()
            .iter()
            .any(|v| v["name"] == account_type)
        {
            return Err("Unsupported account type".into());
        }
        let first = first.unwrap_or(100);
        if !(1..=500).contains(&first) || after.as_ref().is_some_and(|v| v.len() > 64) {
            return Err("Invalid account page bounds".into());
        }
        let filters = filters.unwrap_or_default();
        if filters.len() > 4 {
            return Err("Too many account filters".into());
        }
        let state = ctx.data::<ApiState>()?;
        let level = self::commitment(commitment)?;
        let mut tx = state.pool.begin().await?;
        sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
            .execute(&mut *tx)
            .await?;
        let status = sync(&mut tx, &level).await?;
        if !status.ready || status.held.contains(&account_type) {
            return Err(STALE.into());
        }
        if revision.is_some_and(|r| r != status.revision) {
            return Err("Account revision changed; reload pagination".into());
        }
        let mut sql=QueryBuilder::<Postgres>::new("SELECT *,lamports::text AS atoms FROM indexed_accounts WHERE NOT deleted AND commitment=");
        sql.push_bind(level)
            .push(" AND account_type=")
            .push_bind(account_type.clone());
        if let Some(after) = after {
            sql.push(" AND address>").push_bind(after);
        }
        for filter in filters {
            if !(0..=131072).contains(&filter.offset) || filter.bytes.len() > 256 {
                return Err("Invalid account filter".into());
            }
            let bytes = bs58::decode(filter.bytes)
                .into_vec()
                .map_err(|_| async_graphql::Error::new("Invalid filter encoding"))?;
            if bytes.is_empty() || bytes.len() > 128 {
                return Err("Invalid account filter length".into());
            }
            if let Some(field) =
                account_data::indexed_filter_field(&account_type, filter.offset, bytes.len())
            {
                sql.push(format!(" AND data->>'{field}'="))
                    .push_bind(bs58::encode(bytes).into_string());
                continue;
            }
            sql.push(" AND substring(decode(raw_base64,'base64') FROM ")
                .push_bind(filter.offset + 1)
                .push(" FOR ")
                .push_bind(bytes.len() as i32)
                .push(")=")
                .push_bind(bytes);
        }
        sql.push(" ORDER BY address LIMIT ").push_bind(first + 1);
        let mut rows = sql.build().fetch_all(&mut *tx).await?;
        tx.commit().await?;
        let has_next_page = rows.len() > first as usize;
        rows.truncate(first as usize);
        let nodes: Vec<_> = rows.into_iter().map(account).collect();
        let end_cursor = nodes.last().map(|n| n.address.clone());
        Ok(AccountPage {
            nodes,
            sync: status,
            has_next_page,
            end_cursor,
        })
    }

    #[graphql(complexity = "100")]
    async fn raw_accounts(
        &self,
        ctx: &Context<'_>,
        addresses: Vec<String>,
    ) -> async_graphql::Result<GqlJson<Value>> {
        if addresses.len() > 100 || addresses.iter().any(|k| k.len() > 64) {
            return Err("Too many account addresses".into());
        }
        let state = ctx.data::<ApiState>()?;
        let mut tx = state.pool.begin().await?;
        sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
            .execute(&mut *tx)
            .await?;
        let status = sync(&mut tx, "confirmed").await?;
        if !status.ready {
            return Err(STALE.into());
        }
        let program: Option<String> =
            sqlx::query_scalar("SELECT program_id FROM indexer_identity WHERE singleton")
                .fetch_optional(&mut *tx)
                .await?;
        let rows=sqlx::query("SELECT address,raw_base64,lamports::text AS lamports,$2::text AS owner,account_type FROM indexed_accounts WHERE commitment='confirmed' AND NOT deleted AND address=ANY($1) UNION ALL SELECT address,raw_base64,'0',owner,'' FROM mint_cache WHERE address=ANY($1)").bind(&addresses).bind(program.unwrap_or_default()).fetch_all(&mut *tx).await?;
        if !status.held.is_empty() {
            let known: std::collections::HashSet<String> = rows
                .iter()
                .filter(|r| !status.held.contains(&r.get("account_type")))
                .map(|r| r.get("address"))
                .collect();
            if !addresses.iter().all(|address| known.contains(address)) {
                return Err(STALE.into());
            }
        }
        let mapped:std::collections::HashMap<String,Value>=rows.into_iter().map(|r| (r.get("address"),serde_json::json!({"rawBase64":r.get::<String,_>("raw_base64"),"lamports":r.get::<String,_>("lamports"),"owner":r.get::<String,_>("owner")}))).collect();
        tx.commit().await?;
        Ok(GqlJson(Value::Array(
            addresses
                .iter()
                .map(|a| mapped.get(a).cloned().unwrap_or(Value::Null))
                .collect(),
        )))
    }

    /// One page of prediction or multi-outcome markets. Each market carries its
    /// `MarketMetadata`, or null when none is indexed for it.
    #[graphql(complexity = "500 + 50 * child_complexity")]
    async fn markets_with_metadata(
        &self,
        ctx: &Context<'_>,
        account_type: String,
        commitment: Option<String>,
        first: Option<i32>,
        after: Option<String>,
    ) -> async_graphql::Result<MarketWithMetadataPage> {
        if !MARKET_TYPES.contains(&account_type.as_str()) {
            return Err("Unsupported market account type".into());
        }
        let first = first.unwrap_or(100);
        if !(1..=500).contains(&first) || after.as_ref().is_some_and(|v| v.len() > 64) {
            return Err("Invalid account page bounds".into());
        }
        let state = ctx.data::<ApiState>()?;
        let level = self::commitment(commitment)?;
        let mut tx = state.pool.begin().await?;
        sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
            .execute(&mut *tx)
            .await?;
        let status = sync(&mut tx, &level).await?;
        let held = |name: &str| status.held.iter().any(|h| h == name);
        if !status.ready || held(account_type.as_str()) || held("MarketMetadata") {
            return Err(STALE.into());
        }
        let mut sql = QueryBuilder::<Postgres>::new(
            "SELECT m.address,m.account_type,m.data,m.raw_base64,m.lamports::text AS atoms,\
             m.slot,m.revision,md.address AS md_address,md.account_type AS md_account_type,\
             md.data AS md_data,md.raw_base64 AS md_raw_base64,md.lamports::text AS md_atoms,\
             md.slot AS md_slot,md.revision AS md_revision \
             FROM indexed_accounts m LEFT JOIN indexed_accounts md \
             ON md.commitment=m.commitment AND md.address=m.data->>'metadata' \
             AND md.account_type='MarketMetadata' AND NOT md.deleted \
             WHERE NOT m.deleted AND m.commitment=",
        );
        sql.push_bind(level)
            .push(" AND m.account_type=")
            .push_bind(account_type);
        if let Some(after) = after {
            sql.push(" AND m.address>").push_bind(after);
        }
        sql.push(" ORDER BY m.address LIMIT ").push_bind(first + 1);
        let mut rows = sql.build().fetch_all(&mut *tx).await?;
        tx.commit().await?;
        let has_next_page = rows.len() > first as usize;
        rows.truncate(first as usize);
        let nodes: Vec<_> = rows.into_iter().map(market_with_metadata).collect();
        let end_cursor = nodes.last().map(|n| n.market.address.clone());
        Ok(MarketWithMetadataPage {
            nodes,
            sync: status,
            has_next_page,
            end_cursor,
        })
    }

    /// One shared order book: its SharedBook account (null if there is none),
    /// with the orders and price levels that name it, read in one transaction.
    /// Each list holds up to 2000 accounts; a larger book is an error.
    #[graphql(complexity = "500 + 50 * child_complexity")]
    async fn shared_book_snapshot(
        &self,
        ctx: &Context<'_>,
        book: String,
        commitment: Option<String>,
    ) -> async_graphql::Result<SharedBookSnapshot> {
        let book = book_key(&book)?;
        let state = ctx.data::<ApiState>()?;
        let level = self::commitment(commitment)?;
        let mut tx = state.pool.begin().await?;
        sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
            .execute(&mut *tx)
            .await?;
        let status = sync(&mut tx, &level).await?;
        let held = |name: &str| status.held.iter().any(|h| h == name);
        if !status.ready || BOOK_TYPES.iter().any(|name| held(name)) {
            return Err(STALE.into());
        }
        let row = sqlx::query(
            "SELECT *,lamports::text AS atoms FROM indexed_accounts WHERE NOT deleted \
             AND commitment=$1 AND account_type='SharedBook' AND address=$2",
        )
        .bind(&level)
        .bind(&book)
        .fetch_optional(&mut *tx)
        .await?;
        // SharedOrder.book is at byte 72 and SharedPriceLevel.book at byte 8.
        let orders = book_members(&mut tx, &level, "SharedOrder", 72, &book).await?;
        let levels = book_members(&mut tx, &level, "SharedPriceLevel", 8, &book).await?;
        tx.commit().await?;
        Ok(SharedBookSnapshot {
            book: row.map(account),
            orders,
            levels,
            sync: status,
        })
    }
}
