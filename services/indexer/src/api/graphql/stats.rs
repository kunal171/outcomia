//! Platform-wide totals for the public stats page.
//!
//! Amounts are raw atoms of one mint and are never summed across mints.
//! Every number is read from indexed chain data; nothing here is estimated.
use super::leaderboards::SET_ADDRESS;
use crate::api::ApiState;
use async_graphql::{Context, Object, SimpleObject};
use sqlx::Row;

/// Days of daily activity returned for the charts.
const DAYS: i64 = 30;

#[derive(SimpleObject)]
pub struct PlatformStats {
    /// Wallets the indexer knows: signed in, or seen registering on chain.
    pub users: i64,
    /// Of those, first seen in the last 24 hours.
    #[graphql(name = "newUsers24h")]
    pub new_users_24h: i64,
    pub profiles: i64,
    /// Distinct wallets on either side of a trade.
    pub traders: i64,
    #[graphql(name = "traders24h")]
    pub traders_24h: i64,
    /// Fills between two different wallets.
    pub trades: i64,
    #[graphql(name = "trades24h")]
    pub trades_24h: i64,
    /// Binary and multi-outcome markets, any status.
    pub prediction_markets: i64,
    pub spot_markets: i64,
    /// Prediction markets still open, including ones past their close time
    /// that wait for a result.
    pub open_markets: i64,
    pub resolved_markets: i64,
    /// Callouts (challenges) created, and how many were accepted.
    pub callouts: i64,
    pub callouts_accepted: i64,
    pub clubs: i64,
    /// Unix seconds of the first indexed trade.
    pub first_trade_at: Option<i64>,
    /// The latest indexed trade slot; totals are current as of it.
    pub slot: Option<String>,
    /// Volume per collateral mint, largest first.
    pub volume: Vec<MintVolume>,
    /// The last 30 days, oldest first; days without trades are left out.
    pub daily: Vec<DailyActivity>,
}

#[derive(SimpleObject)]
pub struct MintVolume {
    pub mint: String,
    pub decimals: Option<i32>,
    /// Most common quote symbol in its markets' metadata, if any.
    pub symbol: Option<String>,
    pub volume: String,
    #[graphql(name = "volume24h")]
    pub volume_24h: String,
    pub trades: i64,
}

#[derive(SimpleObject)]
pub struct DailyActivity {
    /// Unix seconds at 00:00 UTC.
    pub day: i64,
    pub mint: String,
    pub volume: String,
    pub trades: i64,
    pub traders: i64,
}

#[derive(Default)]
pub struct StatsQuery;
#[Object]
impl StatsQuery {
    /// Totals across the whole platform: users, traders, trades, markets,
    /// callouts, clubs, volume per mint and the last 30 days of activity.
    #[graphql(complexity = "1000 + 10 * child_complexity")]
    async fn platform_stats(&self, ctx: &Context<'_>) -> async_graphql::Result<PlatformStats> {
        let pool = &ctx.data::<ApiState>()?.heavy;
        let totals = sqlx::query(sqlx::AssertSqlSafe(format!(
            "WITH wallets AS (
                 SELECT taker AS wallet, block_time FROM indexed_trades
                 UNION ALL
                 SELECT maker, block_time FROM indexed_trades WHERE maker <> '{SET_ADDRESS}')
             SELECT
               (SELECT COUNT(*) FROM users) AS users,
               (SELECT COUNT(*) FROM users WHERE created_at >= NOW() - INTERVAL '1 day') AS new_users_24h,
               (SELECT COUNT(*) FROM profiles) AS profiles,
               (SELECT COUNT(DISTINCT wallet) FROM wallets) AS traders,
               (SELECT COUNT(DISTINCT wallet) FROM wallets WHERE block_time >= $1) AS traders_24h,
               (SELECT COUNT(*) FROM indexed_trades WHERE maker <> taker) AS trades,
               (SELECT COUNT(*) FROM indexed_trades WHERE maker <> taker AND block_time >= $1) AS trades_24h,
               (SELECT COUNT(*) FROM market_assets WHERE kind IN ('BINARY', 'MULTI')) AS prediction_markets,
               (SELECT COUNT(*) FROM market_assets WHERE kind = 'SPOT') AS spot_markets,
               (SELECT COUNT(*) FROM market_assets
                 WHERE kind IN ('BINARY', 'MULTI') AND status ? 'open') AS open_markets,
               (SELECT COUNT(*) FROM market_assets
                 WHERE kind IN ('BINARY', 'MULTI') AND status ? 'resolved') AS resolved_markets,
               (SELECT COUNT(*) FROM decoded_instructions
                 WHERE instruction_name = 'create_challenge') AS callouts,
               (SELECT COUNT(*) FROM decoded_instructions
                 WHERE instruction_name = 'accept_challenge') AS callouts_accepted,
               (SELECT COUNT(*) FROM indexed_accounts
                 WHERE account_type = 'Club' AND NOT deleted) AS clubs,
               (SELECT MIN(block_time) FROM indexed_trades) AS first_trade_at,
               (SELECT MAX(slot)::text FROM indexed_trades) AS slot"
        )))
        .bind(since(86_400))
        .fetch_one(pool)
        .await?;
        let volume = sqlx::query(
            "SELECT a.mint, MAX(mc.decimals) AS decimals,
                    SUM(t.quote_atoms)::text AS volume,
                    COALESCE(SUM(t.quote_atoms) FILTER (WHERE t.block_time >= $1), 0)::text AS volume_24h,
                    COUNT(*) AS trades,
                    (SELECT md.data->>'quoteSymbol' FROM indexed_accounts md
                       JOIN market_assets s ON s.market = md.data->>'market'
                      WHERE md.account_type = 'MarketMetadata' AND s.mint = a.mint
                        AND COALESCE(md.data->>'quoteSymbol', '') <> ''
                      GROUP BY 1 ORDER BY COUNT(*) DESC, 1 LIMIT 1) AS symbol
               FROM indexed_trades t JOIN market_assets a ON a.market = t.market
               LEFT JOIN mint_cache mc ON mc.address = a.mint
              WHERE a.mint IS NOT NULL AND t.maker <> t.taker
              GROUP BY a.mint ORDER BY SUM(t.quote_atoms) DESC, a.mint",
        )
        .bind(since(86_400))
        .fetch_all(pool)
        .await?;
        let daily = sqlx::query(sqlx::AssertSqlSafe(format!(
            "WITH recent AS (
                 SELECT (t.block_time / 86400) * 86400 AS day, a.mint, t.quote_atoms,
                        t.maker, t.taker
                   FROM indexed_trades t JOIN market_assets a ON a.market = t.market
                  WHERE a.mint IS NOT NULL AND t.maker <> t.taker AND t.block_time >= $1)
             SELECT r.day, r.mint, SUM(r.quote_atoms)::text AS volume, COUNT(*) AS trades,
                    (SELECT COUNT(DISTINCT w) FROM recent x
                       CROSS JOIN LATERAL (VALUES (x.taker), (x.maker)) AS v(w)
                      WHERE x.day = r.day AND x.mint = r.mint AND w <> '{SET_ADDRESS}') AS traders
               FROM recent r GROUP BY r.day, r.mint ORDER BY r.day, r.mint"
        )))
        .bind(since(DAYS * 86_400))
        .fetch_all(pool)
        .await?;
        Ok(PlatformStats {
            users: totals.get("users"),
            new_users_24h: totals.get("new_users_24h"),
            profiles: totals.get("profiles"),
            traders: totals.get("traders"),
            traders_24h: totals.get("traders_24h"),
            trades: totals.get("trades"),
            trades_24h: totals.get("trades_24h"),
            prediction_markets: totals.get("prediction_markets"),
            spot_markets: totals.get("spot_markets"),
            open_markets: totals.get("open_markets"),
            resolved_markets: totals.get("resolved_markets"),
            callouts: totals.get("callouts"),
            callouts_accepted: totals.get("callouts_accepted"),
            clubs: totals.get("clubs"),
            first_trade_at: totals.get("first_trade_at"),
            slot: totals.get("slot"),
            volume: volume
                .iter()
                .map(|r| MintVolume {
                    mint: r.get("mint"),
                    decimals: r.get::<Option<i16>, _>("decimals").map(i32::from),
                    symbol: r.get("symbol"),
                    volume: r.get("volume"),
                    volume_24h: r.get("volume_24h"),
                    trades: r.get("trades"),
                })
                .collect(),
            daily: daily
                .iter()
                .map(|r| DailyActivity {
                    day: r.get("day"),
                    mint: r.get("mint"),
                    volume: r.get("volume"),
                    trades: r.get("trades"),
                    traders: r.get("traders"),
                })
                .collect(),
        })
    }
}

/// Unix seconds `seconds` ago.
fn since(seconds: i64) -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |now| i64::try_from(now.as_secs()).unwrap_or(i64::MAX))
        - seconds
}
