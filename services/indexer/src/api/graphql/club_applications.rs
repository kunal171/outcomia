//! Who may open a club: progress on the tracks measured from trade history,
//! and applications for the tracks an admin reviews.
//!
//! Nothing here grants permission. A protocol admin signs the on-chain grant;
//! an application is marked approved only once that grant is indexed.
use super::leaderboards::SET_ADDRESS;
use super::profiles::{profiles_for, Profile};
use crate::api::{ApiState, SameOrigin, SignedInWith};
use crate::auth;
use async_graphql::{Context, Enum, InputObject, Object, SimpleObject, ID};
use sqlx::{postgres::PgRow, PgPool, Row};

/// Submissions a user may make in 30 days, withdrawn ones included.
const MAX_SUBMISSIONS: i64 = 3;

#[derive(Enum, Copy, Clone, Eq, PartialEq)]
pub enum ReviewedTrack {
    Official,
    Creator,
    Event,
    GraduatedMember,
    Vouched,
}
impl ReviewedTrack {
    fn key(self) -> &'static str {
        match self {
            Self::Official => "official",
            Self::Creator => "creator",
            Self::Event => "event",
            Self::GraduatedMember => "graduatedMember",
            Self::Vouched => "vouched",
        }
    }
}

#[derive(InputObject)]
pub struct ClubApplicationInput {
    pub track: ReviewedTrack,
    pub name: String,
    /// https address that supports the application.
    pub link: String,
    pub statement: String,
    pub contact: String,
}

#[derive(SimpleObject)]
pub struct ClubApplication {
    pub id: ID,
    pub wallet: String,
    /// Track key as in the app: `official`, `creator`, ...
    pub track: String,
    pub name: String,
    pub link: String,
    pub statement: String,
    pub contact: String,
    /// `pending`, `approved`, `rejected` or `withdrawn`.
    pub status: String,
    pub note: String,
    pub created_at: String,
    pub decided_at: Option<String>,
    pub decided_by: Option<String>,
    /// Whether the wallet has an indexed on-chain grant now.
    pub granted: bool,
    pub profile: Option<Profile>,
}

/// Progress on the tracks measured from trade history, in the token the
/// platform takes club deposits in.
#[derive(SimpleObject)]
pub struct ClubProgress {
    pub wallet: String,
    pub profile: Option<Profile>,
    /// Rank among wallets meeting the season's minimums; `None` below them.
    pub season_rank: Option<i64>,
    /// Realized dollars in resolved markets that closed in the last 30 days.
    pub season_profit: String,
    pub season_trades: i64,
    pub season_markets: i64,
    pub age_days: i64,
    pub active_weeks: i64,
    pub trades: i64,
    pub markets: i64,
    pub volume: String,
    /// Resolved markets with a non-zero result, and those won.
    pub decided: i64,
    pub wins: i64,
    pub leaderboard: bool,
    pub active_member: bool,
    pub forecaster: bool,
}

const COLUMNS: &str = "a.id::text AS id,a.wallet,a.track,a.name,a.link,a.statement,a.contact,a.status,a.note,a.decided_by,
  to_char(a.created_at AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS\"Z\"') AS created_at,
  to_char(a.decided_at AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS\"Z\"') AS decided_at,
  EXISTS(SELECT 1 FROM indexed_accounts g WHERE g.commitment='confirmed' AND g.account_type='ClubCreatorGrant' AND NOT g.deleted AND g.data->>'wallet'=a.wallet) AS granted";

fn from_row(row: &PgRow) -> ClubApplication {
    ClubApplication {
        id: ID(row.get("id")),
        wallet: row.get("wallet"),
        track: row.get("track"),
        name: row.get("name"),
        link: row.get("link"),
        statement: row.get("statement"),
        contact: row.get("contact"),
        status: row.get("status"),
        note: row.get("note"),
        created_at: row.get("created_at"),
        decided_at: row.get("decided_at"),
        decided_by: row.get("decided_by"),
        granted: row.get("granted"),
        profile: None,
    }
}

async fn load(pool: &PgPool, id: &str) -> sqlx::Result<ClubApplication> {
    sqlx::query(sqlx::AssertSqlSafe(format!(
        "SELECT {COLUMNS} FROM club_applications a WHERE a.id=$1::text::uuid"
    )))
    .bind(id)
    .fetch_one(pool)
    .await
    .map(|row| from_row(&row))
}

/// The signed-in user's id and Solana wallet.
fn signed_in<'a>(ctx: &'a Context<'_>) -> async_graphql::Result<(&'a str, &'a str)> {
    match ctx
        .data_opt::<Option<auth::User>>()
        .and_then(Option::as_ref)
    {
        Some(auth::User {
            id,
            wallet: Some(wallet),
            ..
        }) => Ok((id, wallet)),
        _ => Err("Sign in with your Solana wallet first".into()),
    }
}

/// Cookies authenticate the session, so writes also need the app's own origin.
fn same_origin(ctx: &Context<'_>) -> async_graphql::Result<()> {
    if ctx.data_opt::<SameOrigin>().is_some_and(|s| s.0) {
        Ok(())
    } else {
        Err("Sign in with your Solana wallet first".into())
    }
}

/// Inputs: the request. Errors: unless the session was proven by the Solana
/// signature of a wallet with an active on-chain admin record, read from
/// current indexed data. Returns: that wallet.
async fn admin(ctx: &Context<'_>) -> async_graphql::Result<String> {
    let (_, wallet) = signed_in(ctx)?;
    if !ctx
        .data_opt::<SignedInWith>()
        .is_some_and(|s| s.0 == "solana")
    {
        return Err("Sign in with your Solana wallet first".into());
    }
    let active: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM indexed_accounts r JOIN account_sync s ON s.commitment=r.commitment
          WHERE r.commitment='confirmed' AND r.account_type='AdminRecord' AND NOT r.deleted
            AND r.data->>'authority'=$1 AND r.data->'status' ? 'active'
            AND s.ready AND s.observed_at>NOW()-INTERVAL '2 minutes')",
    )
    .bind(wallet)
    .fetch_one(&ctx.data::<ApiState>()?.pool)
    .await?;
    if active {
        Ok(wallet.to_owned())
    } else {
        Err("An active administrator role is required".into())
    }
}

fn text(value: &str, len: std::ops::RangeInclusive<usize>, multiline: bool) -> Option<String> {
    let value = value.trim();
    (len.contains(&value.chars().count())
        && !value
            .chars()
            .any(|c| c.is_control() && !(multiline && c == '\n')))
    .then(|| value.to_owned())
}

/// Inputs: raw application. Errors: a message the applicant can act on.
/// Returns: trimmed name, link, statement and contact.
fn validate(input: &ClubApplicationInput) -> Result<[String; 4], &'static str> {
    let name = text(&input.name, 2..=80, false).ok_or("Names are 2–80 characters on one line")?;
    let link = text(&input.link, 12..=200, false)
        .filter(|l| {
            // '@' is fine in a path (youtube.com/@name) but not in the host,
            // where it would disguise the real site.
            let Some(rest) = l.strip_prefix("https://") else {
                return false;
            };
            let host = rest.split(['/', '?', '#']).next().unwrap_or_default();
            host.contains('.')
                && !host.contains('@')
                && !l
                    .chars()
                    .any(|c| c.is_whitespace() || matches!(c, '<' | '>' | '"' | '\\'))
        })
        .ok_or("Links must be a valid https:// address up to 200 characters")?;
    let statement = text(&input.statement.replace("\r\n", "\n"), 20..=1000, true)
        .ok_or("Tell us why in 20–1,000 characters")?;
    let contact = text(&input.contact, 3..=120, false)
        .ok_or("Contact details are 3–120 characters on one line")?;
    Ok([name, link, statement, contact])
}

/// Progress of every wallet that traded; `$1` limits it to one wallet or is
/// NULL. A season is the resolved markets that closed in the last 30 days.
/// Self-trades count for nothing. Ranks are computed before that filter.
fn progress_sql(filter: &str) -> String {
    format!(
        "WITH clock AS (SELECT EXTRACT(EPOCH FROM NOW())::bigint AS now),
         cfg AS (SELECT data->>'depositMint' AS mint, power(10::numeric,(data->>'depositMintDecimals')::int) AS unit
                   FROM indexed_accounts WHERE commitment='confirmed' AND account_type='ClubRulesConfig' AND NOT deleted),
         assets AS (SELECT a.market FROM market_assets a JOIN cfg ON cfg.mint=a.mint),
         legs AS MATERIALIZED (
             SELECT l.wallet,l.market,l.block_time,l.volume FROM trade_legs l JOIN assets USING(market)
              WHERE l.wallet<>l.counterparty AND l.wallet<>'{SET_ADDRESS}' AND l.block_time IS NOT NULL),
         closes AS (
             SELECT DISTINCT ON (address) address AS market,
                    COALESCE(data->>'closeTs',data->'terms'->>'closeTs')::bigint AS close_ts
               FROM indexed_accounts WHERE account_type IN ('PredictionMarket','MultiOutcomeMarket')
              ORDER BY address,(commitment='confirmed') DESC,slot DESC),
         results AS MATERIALIZED (
             SELECT r.wallet,r.market,r.profit,
                    COALESCE(c.close_ts BETWEEN clock.now-2592000 AND clock.now,FALSE) AS in_season
               FROM resolved_market_results r JOIN cfg ON cfg.mint=r.mint CROSS JOIN clock
               LEFT JOIN closes c ON c.market=r.market WHERE r.wallet<>'{SET_ADDRESS}'
                AND EXISTS(SELECT 1 FROM legs l WHERE l.wallet=r.wallet AND l.market=r.market)),
         activity AS (
             SELECT wallet,COUNT(*) AS trades,COUNT(DISTINCT market) AS markets,SUM(volume) AS volume,
                    (MAX(clock.now)-MIN(block_time))/86400 AS age_days,
                    COUNT(DISTINCT (clock.now-block_time)/604800)
                      FILTER (WHERE block_time>clock.now-2419200 AND block_time<=clock.now) AS weeks
               FROM legs CROSS JOIN clock GROUP BY wallet),
         season_trades AS (
             SELECT l.wallet,COUNT(*) AS trades FROM legs l
               JOIN results r ON r.wallet=l.wallet AND r.market=l.market AND r.in_season GROUP BY l.wallet),
         totals AS (
             SELECT wallet,COALESCE(SUM(profit) FILTER (WHERE in_season),0) AS profit,
                    COUNT(*) FILTER (WHERE in_season) AS markets,SUM(profit) AS all_profit,
                    COUNT(*) FILTER (WHERE profit<>0) AS decided,COUNT(*) FILTER (WHERE profit>0) AS wins
               FROM results GROUP BY wallet),
         joined AS (
             SELECT a.wallet,a.trades,a.markets,a.volume/cfg.unit AS volume,a.age_days,a.weeks,
                    COALESCE(t.profit,0)/cfg.unit AS season_profit,COALESCE(t.markets,0) AS season_markets,
                    COALESCE(s.trades,0) AS season_trades,COALESCE(t.decided,0) AS decided,
                    COALESCE(t.wins,0) AS wins,COALESCE(t.all_profit,0) AS all_profit
               FROM activity a CROSS JOIN cfg LEFT JOIN totals t USING(wallet) LEFT JOIN season_trades s USING(wallet)),
         ranked AS (
             SELECT wallet,RANK() OVER (ORDER BY season_profit DESC) AS season_rank FROM joined
              WHERE season_profit>0 AND season_markets>=10 AND season_trades>=20),
         scored AS (
             SELECT j.*,r.season_rank,COALESCE(r.season_rank<=25,FALSE) AS leaderboard,
                    (j.age_days>=30 AND j.weeks>=3 AND j.trades>=40 AND j.markets>=15 AND j.volume>=500) AS active_member,
                    (j.decided>=30 AND j.wins*100>=j.decided*60 AND j.all_profit>0) AS forecaster
               FROM joined j LEFT JOIN ranked r USING(wallet))
         SELECT wallet,season_rank,round(season_profit,2)::text AS season_profit,season_trades,season_markets,
                age_days,weeks,trades,markets,round(volume,2)::text AS volume,decided,wins,
                leaderboard,active_member,forecaster
           FROM scored WHERE ($1::text IS NULL OR wallet=$1) AND {filter}
          ORDER BY season_rank NULLS LAST,wallet LIMIT 100"
    )
}

async fn progress(
    pool: &PgPool,
    wallet: Option<&str>,
    filter: &str,
) -> async_graphql::Result<Vec<ClubProgress>> {
    // Missing history or club settings must not read as "not qualified".
    let ready: bool = sqlx::query_scalar(
        "SELECT COALESCE((SELECT ready FROM history_sync WHERE singleton),FALSE)
            AND COALESCE((SELECT ready FROM account_sync WHERE commitment='confirmed'),FALSE)
            AND EXISTS(SELECT 1 FROM indexed_accounts WHERE commitment='confirmed' AND account_type='ClubRulesConfig'
                         AND NOT deleted AND data->>'depositMint'<>$1)",
    )
    .bind(SET_ADDRESS)
    .fetch_one(pool)
    .await?;
    if !ready {
        return Err("Trading history is warming or stale; try again shortly".into());
    }
    let rows = sqlx::query(sqlx::AssertSqlSafe(progress_sql(filter)))
        .bind(wallet)
        .fetch_all(pool)
        .await?;
    let mut profiles = profiles_for(
        pool,
        &rows.iter().map(|r| r.get("wallet")).collect::<Vec<_>>(),
    )
    .await?;
    Ok(rows
        .iter()
        .map(|r| {
            let wallet: String = r.get("wallet");
            ClubProgress {
                profile: profiles.remove(&wallet),
                wallet,
                season_rank: r.get("season_rank"),
                season_profit: r.get("season_profit"),
                season_trades: r.get("season_trades"),
                season_markets: r.get("season_markets"),
                age_days: r.get("age_days"),
                active_weeks: r.get("weeks"),
                trades: r.get("trades"),
                markets: r.get("markets"),
                volume: r.get("volume"),
                decided: r.get("decided"),
                wins: r.get("wins"),
                leaderboard: r.get("leaderboard"),
                active_member: r.get("active_member"),
                forecaster: r.get("forecaster"),
            }
        })
        .collect())
}

#[derive(Default)]
pub struct ClubApplicationsQuery;
#[Object]
impl ClubApplicationsQuery {
    /// The signed-in wallet's track progress; `None` if it never traded.
    #[graphql(complexity = "1000 + 10 * child_complexity")]
    async fn my_club_progress(
        &self,
        ctx: &Context<'_>,
    ) -> async_graphql::Result<Option<ClubProgress>> {
        let (_, wallet) = signed_in(ctx)?;
        let pool = &ctx.data::<ApiState>()?.heavy;
        Ok(progress(pool, Some(wallet), "TRUE").await?.pop())
    }

    /// The signed-in user's applications, newest first.
    #[graphql(complexity = "100 + 10 * child_complexity")]
    async fn my_club_applications(
        &self,
        ctx: &Context<'_>,
    ) -> async_graphql::Result<Vec<ClubApplication>> {
        let (user, _) = signed_in(ctx)?;
        let rows = sqlx::query(sqlx::AssertSqlSafe(format!(
            "SELECT {COLUMNS} FROM club_applications a WHERE a.user_id=$1::text::uuid ORDER BY a.created_at DESC LIMIT 20"
        )))
        .bind(user)
        .fetch_all(&ctx.data::<ApiState>()?.pool)
        .await?;
        Ok(rows.iter().map(from_row).collect())
    }

    /// Protocol admins: pending applications, oldest first.
    #[graphql(complexity = "100 + 10 * child_complexity")]
    async fn club_applications(
        &self,
        ctx: &Context<'_>,
    ) -> async_graphql::Result<Vec<ClubApplication>> {
        admin(ctx).await?;
        let pool = &ctx.data::<ApiState>()?.pool;
        let rows = sqlx::query(sqlx::AssertSqlSafe(format!(
            "SELECT {COLUMNS} FROM club_applications a WHERE a.status='pending' ORDER BY a.created_at,a.id LIMIT 100"
        )))
        .fetch_all(pool)
        .await?;
        let mut rows: Vec<_> = rows.iter().map(from_row).collect();
        let wallets: Vec<_> = rows.iter().map(|r| r.wallet.clone()).collect();
        let mut profiles = profiles_for(pool, &wallets).await?;
        for row in &mut rows {
            row.profile = profiles.remove(&row.wallet);
        }
        Ok(rows)
    }

    /// Protocol admins: wallets that qualify from trade history and have no
    /// grant yet, best season rank first.
    #[graphql(complexity = "1000 + 10 * child_complexity")]
    async fn qualified_club_wallets(
        &self,
        ctx: &Context<'_>,
    ) -> async_graphql::Result<Vec<ClubProgress>> {
        admin(ctx).await?;
        progress(
            &ctx.data::<ApiState>()?.heavy,
            None,
            "(leaderboard OR active_member OR forecaster) AND NOT EXISTS(SELECT 1 FROM indexed_accounts g
               WHERE g.commitment='confirmed' AND g.account_type='ClubCreatorGrant' AND NOT g.deleted AND g.data->>'wallet'=scored.wallet)",
        )
        .await
    }
}

#[derive(Default)]
pub struct ClubApplicationsMutation;
#[Object]
impl ClubApplicationsMutation {
    /// Applies for a reviewed track. One application can be pending at a time.
    #[graphql(complexity = "500 + child_complexity")]
    async fn submit_club_application(
        &self,
        ctx: &Context<'_>,
        input: ClubApplicationInput,
    ) -> async_graphql::Result<ClubApplication> {
        same_origin(ctx)?;
        let (user, wallet) = signed_in(ctx)?;
        let [name, link, statement, contact] =
            validate(&input).map_err(async_graphql::Error::new)?;
        let pool = &ctx.data::<ApiState>()?.pool;
        let mut tx = pool.begin().await?;
        // Locking the user serializes the checks below with a second request.
        sqlx::query("SELECT 1 FROM users WHERE id=$1::text::uuid FOR UPDATE")
            .bind(user)
            .execute(&mut *tx)
            .await?;
        let (pending, recent): (i64, i64) = sqlx::query_as(
            "SELECT COUNT(*) FILTER (WHERE status='pending'),
                    COUNT(*) FILTER (WHERE created_at>NOW()-INTERVAL '30 days')
               FROM club_applications WHERE user_id=$1::text::uuid",
        )
        .bind(user)
        .fetch_one(&mut *tx)
        .await?;
        if pending > 0 {
            return Err("You already have an application in review".into());
        }
        if recent >= MAX_SUBMISSIONS {
            return Err("You can apply three times in 30 days; try again later".into());
        }
        let id: String = sqlx::query_scalar(
            "INSERT INTO club_applications(user_id,wallet,track,name,link,statement,contact)
             VALUES($1::text::uuid,$2,$3,$4,$5,$6,$7) RETURNING id::text",
        )
        .bind(user)
        .bind(wallet)
        .bind(input.track.key())
        .bind(name)
        .bind(link)
        .bind(statement)
        .bind(contact)
        .fetch_one(&mut *tx)
        .await?;
        tx.commit().await?;
        Ok(load(pool, &id).await?)
    }

    /// Withdraws the signed-in user's pending application.
    #[graphql(complexity = "500 + child_complexity")]
    async fn withdraw_club_application(&self, ctx: &Context<'_>) -> async_graphql::Result<bool> {
        same_origin(ctx)?;
        let (user, _) = signed_in(ctx)?;
        let done = sqlx::query("UPDATE club_applications SET status='withdrawn' WHERE user_id=$1::text::uuid AND status='pending'")
            .bind(user)
            .execute(&ctx.data::<ApiState>()?.pool)
            .await?;
        Ok(done.rows_affected() == 1)
    }

    /// Protocol admins: records a decision on a pending application. Approval
    /// needs the wallet's on-chain grant, for the same track, already indexed.
    #[graphql(complexity = "500 + child_complexity")]
    async fn decide_club_application(
        &self,
        ctx: &Context<'_>,
        id: ID,
        approve: bool,
        note: Option<String>,
    ) -> async_graphql::Result<ClubApplication> {
        same_origin(ctx)?;
        let admin = admin(ctx).await?;
        let note = text(&note.unwrap_or_default(), 0..=500, true)
            .ok_or("Notes are up to 500 characters")?;
        if id.len() != 36 {
            return Err("Unknown application".into());
        }
        let pool = &ctx.data::<ApiState>()?.pool;
        let done = sqlx::query(
            "UPDATE club_applications a SET status=CASE WHEN $2 THEN 'approved' ELSE 'rejected' END,
                    note=$3,decided_by=$4,decided_at=NOW()
              WHERE a.id::text=$1 AND a.status='pending'
                AND $2=EXISTS(SELECT 1 FROM indexed_accounts g WHERE g.commitment='confirmed'
                      AND g.account_type='ClubCreatorGrant' AND NOT g.deleted
                      AND g.data->>'wallet'=a.wallet AND g.data->'track' ? a.track)",
        )
        .bind(id.as_str())
        .bind(approve)
        .bind(note)
        .bind(admin)
        .execute(pool)
        .await?;
        if done.rows_affected() == 0 {
            return Err(if approve {
                "The grant for this track is not indexed yet, or the application was already decided"
            } else {
                "This wallet already has a grant for this track, or the application was already decided"
            }
            .into());
        }
        Ok(load(pool, id.as_str()).await?)
    }
}
