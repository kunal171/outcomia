//! Free fantasy contests. The fixture row serializes acceptance and the kickoff draw.
use super::gameday_funded as funded;
use crate::auth::{self, AuthError, AuthState, Result};
use axum::{
    extract::State,
    http::{HeaderMap, StatusCode},
    routing::post,
    Json, Router,
};
use rand::{rngs::OsRng, seq::SliceRandom};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sqlx::{PgPool, Postgres, Transaction};
use std::{collections::HashSet, time::Duration};

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
enum Request {
    Fixtures,
    FriendWallet {
        username: String,
    },
    Board {
        fixture: String,
        invite: Option<String>,
        after: Option<String>,
    },
    Enter {
        fixture: String,
        name: String,
        players: Vec<String>,
        captain: String,
        mode: Mode,
        friend: Option<String>,
        auto_match: bool,
        paid_entry: Option<String>,
        tier: Option<String>,
        response_to: Option<String>,
    },
    Accept {
        fixture: String,
        name: String,
        players: Vec<String>,
        captain: String,
        challenge: String,
    },
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum Mode {
    Pool,
    Link,
    Friend,
}

#[derive(Deserialize)]
struct Starter {
    id: String,
    position: String,
    club: String,
}

#[derive(Serialize, sqlx::FromRow)]
struct Team {
    id: String,
    name: String,
    players: Vec<String>,
    captain: String,
    mode: String,
    status: String,
    mine: bool,
    opponent: Option<Value>,
    paid_entry: Option<String>,
    paid_owner: Option<String>,
    tier: Option<String>,
    settlement: Option<Value>,
}

const INVALID: AuthError = AuthError(StatusCode::BAD_REQUEST, "Invalid team or formation");
const CLOSED: AuthError = AuthError(StatusCode::CONFLICT, "Team picking has closed");
const UNAVAILABLE: AuthError = AuthError(StatusCode::NOT_FOUND, "Challenge is unavailable");

pub(super) fn router(state: AuthState) -> Router {
    Router::new()
        .route("/gameday/teams", post(handle))
        .with_state(state)
}

async fn handle(
    State(state): State<AuthState>,
    headers: HeaderMap,
    Json(request): Json<Request>,
) -> Result<Json<Value>> {
    auth::check_origin(&state, &headers)?;
    if matches!(request, Request::Fixtures) {
        let fixtures: Vec<Value> = sqlx::query_scalar(
            "SELECT jsonb_build_object('id', id, 'title', title,
                'kickoff', (extract(epoch FROM kickoff)*1000)::bigint)
             FROM gameday_fixtures f WHERE NOT entries_pending AND kickoff > now() - interval '7 days'
               AND (kickoff <= now() OR NOT automated OR EXISTS (
                 SELECT 1 FROM gameday_schedule s WHERE s.id=f.id AND s.scheduled AND s.kickoff=f.kickoff
                   AND s.home_id=f.source_home_id AND s.away_id=f.source_away_id
               ))
             ORDER BY (kickoff <= now()), kickoff LIMIT 100",
        )
        .fetch_all(&state.pool)
        .await?;
        let schedule: Vec<Value> = sqlx::query_scalar(
            "SELECT jsonb_build_object('id', s.id, 'title', s.title, 'competition', s.competition,
                'kickoff', (extract(epoch FROM s.kickoff)*1000)::bigint)
             FROM gameday_schedule s
             LEFT JOIN gameday_fixtures f ON f.id=s.id AND NOT f.entries_pending
             WHERE s.scheduled AND s.kickoff > now()
               AND (f.id IS NULL OR (f.kickoff=s.kickoff
                 AND f.source_home_id=s.home_id AND f.source_away_id=s.away_id))
             ORDER BY s.kickoff,s.id LIMIT 100",
        )
        .fetch_all(&state.pool)
        .await?;
        return Ok(Json(json!({ "fixtures": fixtures, "schedule": schedule })));
    }
    let user = auth::current(&state.pool, &headers).await?;
    match request {
        Request::Fixtures => unreachable!(),
        Request::FriendWallet { username } => {
            let user = user.ok_or_else(auth::signed_out)?;
            let wallet: Option<String> = sqlx::query_scalar(
                "SELECT u.wallet_address FROM profiles p JOIN users u ON u.id=p.user_id
                 WHERE p.username=$1 AND u.id <> $2::uuid AND u.wallet_address IS NOT NULL
                   AND u.verified_at IS NOT NULL",
            )
            .bind(username.trim().trim_start_matches('@').to_ascii_lowercase())
            .bind(user.id)
            .fetch_optional(&state.pool)
            .await?;
            Ok(Json(json!({ "wallet": wallet.ok_or(INVALID)? })))
        }
        Request::Board {
            fixture,
            invite,
            after,
        } => board(
            &state.pool,
            &fixture,
            user.as_ref().map(|u| u.id.as_str()),
            invite.as_deref(),
            after.as_deref(),
        )
        .await
        .map(Json),
        Request::Enter {
            fixture,
            name,
            players,
            captain,
            mode,
            friend,
            auto_match,
            paid_entry,
            tier,
            response_to,
        } => {
            let user = user.ok_or_else(auth::signed_out)?;
            let mut tx = state.pool.begin().await?;
            let (starters, paid, kickoff): (Value, Option<String>, i64) = sqlx::query_as(
                "SELECT starters, paid_address, extract(epoch FROM kickoff)::bigint FROM gameday_fixtures WHERE id=$1 AND NOT entries_pending FOR UPDATE",
            )
            .bind(&fixture)
            .fetch_optional(&mut *tx)
            .await?
            .ok_or(CLOSED)?;
            validate(&starters, &name, &players, &captain)?;
            if paid.is_none() {
                ensure_open(&mut tx, &fixture).await?;
            }
            let mut response_wallet = None;
            let (mode, recipient, auto_match) = if let Some(target) = response_to {
                // Register the accepting team's confirmed stake without listing
                // it publicly. Pairing is a separate wallet instruction.
                if paid.is_none() {
                    return Err(UNAVAILABLE);
                }
                response_wallet = sqlx::query_scalar::<_, String>(
                    "SELECT a.data->>'owner' FROM gameday_teams t
                     JOIN indexed_accounts a ON a.address=t.paid_entry AND a.commitment='finalized'
                     WHERE t.fixture=$1 AND t.id::text=$2 AND t.status='waiting'
                     AND t.owner <> $3::uuid AND t.tier=$4
                     AND (t.mode IN ('pool','link') OR t.recipient=$3::uuid)
                     AND NOT a.deleted AND a.data->>'refunded'='false'",
                )
                .bind(&fixture)
                .bind(target)
                .bind(&user.id)
                .bind(tier.as_deref())
                .fetch_optional(&mut *tx)
                .await?;
                if response_wallet.is_none() {
                    return Err(UNAVAILABLE);
                }
                ("response", None, false)
            } else {
                match mode {
                    Mode::Pool => ("pool", None, true),
                    Mode::Link => ("link", None, auto_match),
                    Mode::Friend => {
                        let friend = friend
                            .ok_or(INVALID)?
                            .trim()
                            .trim_start_matches('@')
                            .to_ascii_lowercase();
                        let recipient: String = sqlx::query_scalar(
                            "SELECT user_id::text FROM profiles WHERE username=$1 AND user_id <> $2::uuid",
                        ).bind(friend).bind(&user.id).fetch_optional(&mut *tx).await?
                            .ok_or(AuthError(StatusCode::BAD_REQUEST, "Choose another player's Outcomia username"))?;
                        ("friend", Some(recipient), auto_match)
                    }
                }
            };

            let id = if let Some(paid) = paid {
                let entry = paid_entry.as_deref().ok_or(INVALID)?;
                let tier = tier.as_deref().ok_or(INVALID)?;
                let wallet = if let Some(recipient) = recipient.as_ref() {
                    let wallet: Option<String> =
                        sqlx::query_scalar("SELECT wallet_address FROM users WHERE id=$1::uuid")
                            .bind(recipient)
                            .fetch_one(&mut *tx)
                            .await?;
                    Some(wallet.ok_or(INVALID)?)
                } else {
                    response_wallet
                };
                funded::verify_fixture(&mut tx, &paid, &fixture, &starters, kickoff).await?;
                let mut lineup = 0u32;
                let mut captain_index = None;
                for (index, player) in starters.as_array().into_iter().flatten().enumerate() {
                    let id = player["id"].as_str().ok_or(INVALID)?;
                    if players.iter().any(|value| value == id) {
                        lineup |= 1 << index;
                    }
                    if captain == id {
                        captain_index = Some(index);
                    }
                }
                funded::verify_entry(
                    &mut tx,
                    &user,
                    &paid,
                    entry,
                    tier,
                    funded::lineup_hash(name.trim(), &players, &captain),
                    lineup,
                    captain_index.ok_or(INVALID)?,
                    wallet.as_deref(),
                    auto_match,
                )
                .await?;
                sqlx::query_scalar(
                    "INSERT INTO gameday_teams(fixture,owner,name,players,captain,mode,recipient,auto_match,paid_entry,tier)
                     VALUES($1,$2::uuid,$3,$4,$5,$6,$7::uuid,$8,$9,$10)
                     ON CONFLICT (fixture,owner) DO UPDATE SET paid_entry=EXCLUDED.paid_entry
                     WHERE gameday_teams.paid_entry=EXCLUDED.paid_entry RETURNING id::text",
                ).bind(&fixture).bind(&user.id).bind(name.trim()).bind(&players).bind(&captain)
                    .bind(mode).bind(recipient.as_deref()).bind(auto_match).bind(entry).bind(tier)
                    .fetch_optional(&mut *tx).await?.ok_or(INVALID)?
            } else {
                if paid_entry.is_some() || tier.is_some() {
                    return Err(INVALID);
                }
                insert_team(
                    &mut tx,
                    &fixture,
                    &user.id,
                    name.trim(),
                    &players,
                    &captain,
                    mode,
                    recipient.as_deref(),
                    auto_match,
                )
                .await?
            };
            tx.commit().await?;
            Ok(Json(json!({ "id": id })))
        }
        Request::Accept {
            fixture,
            name,
            players,
            captain,
            challenge,
        } => {
            let user = user.ok_or_else(auth::signed_out)?.id;
            let mut tx = state.pool.begin().await?;
            let starters = lock_fixture(&mut tx, &fixture).await?;
            validate(&starters, &name, &players, &captain)?;
            let paid: bool = sqlx::query_scalar(
                "SELECT paid_address IS NOT NULL FROM gameday_fixtures WHERE id=$1",
            )
            .bind(&fixture)
            .fetch_one(&mut *tx)
            .await?;
            if paid {
                return Err(UNAVAILABLE);
            }
            let available: bool = sqlx::query_scalar(
                "SELECT EXISTS(SELECT 1 FROM gameday_teams
                 WHERE fixture=$1 AND id::text=$2 AND status='waiting' AND owner <> $3::uuid
                   AND (mode IN ('pool','link') OR (mode='friend' AND recipient=$3::uuid)))",
            )
            .bind(&fixture)
            .bind(&challenge)
            .bind(&user)
            .fetch_one(&mut *tx)
            .await?;
            if !available {
                return Err(UNAVAILABLE);
            }
            // A player with an unmatched team can accept with their saved XI. Draft edits
            // on the client never silently replace a previously entered team.
            let existing: Option<(String, String)> = sqlx::query_as(
                "SELECT id::text, status FROM gameday_teams WHERE fixture=$1 AND owner=$2::uuid",
            )
            .bind(&fixture)
            .bind(&user)
            .fetch_optional(&mut *tx)
            .await?;
            let id = match existing {
                Some((id, status)) if status == "waiting" => id,
                Some(_) => {
                    return Err(AuthError(
                        StatusCode::CONFLICT,
                        "Your team is already matched",
                    ))
                }
                None => {
                    insert_team(
                        &mut tx,
                        &fixture,
                        &user,
                        name.trim(),
                        &players,
                        &captain,
                        "response",
                        None,
                        false,
                    )
                    .await?
                }
            };
            ensure_open(&mut tx, &fixture).await?;
            pair(&mut tx, &id, &challenge).await?;
            tx.commit().await?;
            Ok(Json(json!({ "id": id })))
        }
    }
}

/// Reads use the same visibility rules for lists and deep links.
async fn board(
    pool: &PgPool,
    fixture: &str,
    user: Option<&str>,
    invite: Option<&str>,
    after: Option<&str>,
) -> Result<Value> {
    let details: Value = sqlx::query_scalar(
        "SELECT jsonb_build_object('id', id, 'title', title, 'starters', starters,
            'kickoff', (extract(epoch FROM kickoff)*1000)::bigint,
            'open', NOT paired AND clock_timestamp() < kickoff AND (NOT automated OR EXISTS (
                SELECT 1 FROM gameday_schedule s WHERE s.id=f.id AND s.scheduled AND s.kickoff=f.kickoff
                   AND s.home_id=f.source_home_id AND s.away_id=f.source_away_id
            )), 'score', match_score,
            'paidAddress', paid_address, 'paidRulesUri', paid_rules_uri,
            'archives', COALESCE((
                SELECT jsonb_object_agg(kind, jsonb_build_object('id', receipt, 'sha256', sha256))
                FROM gameday_archives WHERE fixture=f.id AND published_at IS NOT NULL
            ), '{}'::jsonb))
         FROM gameday_fixtures f WHERE id=$1 AND NOT entries_pending",
    )
    .bind(fixture)
    .fetch_optional(pool)
    .await?
    .ok_or(AuthError(StatusCode::NOT_FOUND, "Fixture unavailable"))?;
    let mut teams: Vec<Team> = sqlx::query_as(
        "WITH visible AS (
           SELECT t.id, t.name, t.players, t.captain, t.mode, t.status,
                  COALESCE(t.owner=$2::uuid,false) AS mine,
                  CASE WHEN t.owner=$2::uuid AND opponent.id IS NOT NULL THEN
                      jsonb_build_object('name', opponent.name, 'players', opponent.players,
                                         'captain', opponent.captain)
                  END AS opponent, t.paid_entry, e.data->>'owner' AS paid_owner, t.tier,
                  CASE WHEN t.owner=$2::uuid AND m.address IS NOT NULL THEN
                      jsonb_build_object('address', m.address, 'outcome', m.data->'finalOutcome',
                          'proposal', m.data->'proposal', 'left', m.data->>'left',
                          'right', m.data->>'right')
                  END AS settlement
           FROM gameday_teams t JOIN gameday_fixtures f ON f.id=t.fixture
           LEFT JOIN gameday_teams opponent ON t.opponent=opponent.id
           LEFT JOIN indexed_accounts e ON e.address=t.paid_entry AND e.commitment='finalized' AND NOT e.deleted
           LEFT JOIN indexed_accounts m ON m.address=e.data->>'matchup' AND m.commitment='finalized'
                AND m.account_type='GameDayMatch' AND NOT m.deleted
           WHERE t.fixture=$1 AND (
             t.owner=$2::uuid OR (t.status='waiting' AND statement_timestamp()<f.kickoff
             AND (t.paid_entry IS NULL OR (e.data->>'refunded'='false' AND e.data->>'matchup' IS NULL)) AND (
                 t.mode='pool' OR (t.mode='friend' AND t.recipient=$2::uuid)
                 OR (t.mode='link' AND t.id::text=$3))))
         ), pinned AS (
           SELECT * FROM visible WHERE mine OR id::text IS NOT DISTINCT FROM $3
         ), page AS (
           SELECT * FROM visible WHERE NOT mine AND id::text IS DISTINCT FROM $3
             AND ($4::text IS NULL OR id::text > $4)
           ORDER BY id LIMIT 11
         )
         SELECT id::text, name, players, captain, mode, status, mine, opponent, paid_entry, paid_owner, tier, settlement FROM (
           SELECT *, 0 AS section FROM pinned UNION ALL SELECT *, 1 FROM page
         ) entries ORDER BY section, id",
    )
    .bind(fixture)
    .bind(user)
    .bind(invite)
    .bind(after)
    .fetch_all(pool)
    .await?;
    let pinned = teams
        .iter()
        .take_while(|team| team.mine || Some(team.id.as_str()) == invite)
        .count();
    let next = if teams.len() > pinned + 10 {
        teams.pop();
        teams.last().map(|team| team.id.clone())
    } else {
        None
    };
    Ok(json!({ "fixture": details, "teams": teams, "next": next, "signedIn": user.is_some() }))
}

async fn lock_fixture(tx: &mut Transaction<'_, Postgres>, fixture: &str) -> Result<Value> {
    let starters = sqlx::query_scalar(
        "SELECT starters FROM gameday_fixtures WHERE id=$1 AND NOT entries_pending FOR UPDATE",
    )
    .bind(fixture)
    .fetch_optional(&mut **tx)
    .await?
    .ok_or(CLOSED)?;
    ensure_open(tx, fixture).await?;
    Ok(starters)
}

async fn ensure_open(tx: &mut Transaction<'_, Postgres>, fixture: &str) -> Result<()> {
    let open: bool = sqlx::query_scalar(
        "SELECT NOT paired AND NOT entries_pending AND clock_timestamp() < kickoff
          AND (NOT automated OR EXISTS (
             SELECT 1 FROM gameday_schedule s WHERE s.id=f.id AND s.scheduled AND s.kickoff=f.kickoff
               AND s.home_id=f.source_home_id AND s.away_id=f.source_away_id
          )) FROM gameday_fixtures f WHERE id=$1",
    )
    .bind(fixture)
    .fetch_one(&mut **tx)
    .await?;
    if !open {
        return Err(CLOSED);
    }
    Ok(())
}

/// The browser and the API use the same allowed formations and captain rule.
fn validate(starters: &Value, name: &str, players: &[String], captain: &str) -> Result<()> {
    if !(1..=40).contains(&name.trim().chars().count())
        || players.len() != 11
        || players.iter().collect::<HashSet<_>>().len() != 11
        || !players.iter().any(|id| id == captain)
    {
        return Err(INVALID);
    }
    let starters: Vec<Starter> = serde_json::from_value(starters.clone()).map_err(|_| INVALID)?;
    if starters.len() != 22
        || starters
            .iter()
            .map(|player| &player.id)
            .collect::<HashSet<_>>()
            .len()
            != 22
        || starters
            .iter()
            .filter(|player| player.club == "home")
            .count()
            != 11
        || starters
            .iter()
            .filter(|player| player.club == "away")
            .count()
            != 11
    {
        return Err(INVALID);
    }
    let mut counts = [0; 4];
    for id in players {
        let player = starters
            .iter()
            .find(|player| player.id == *id)
            .ok_or(INVALID)?;
        counts[match player.position.as_str() {
            "GK" => 0,
            "DEF" => 1,
            "MID" => 2,
            "FWD" => 3,
            _ => return Err(INVALID),
        }] += 1;
    }
    match counts {
        [1, 4..=5, 3..=4, 2..=3] => Ok(()),
        _ => Err(INVALID),
    }
}

#[allow(clippy::too_many_arguments)]
async fn insert_team(
    tx: &mut Transaction<'_, Postgres>,
    fixture: &str,
    owner: &str,
    name: &str,
    players: &[String],
    captain: &str,
    mode: &str,
    recipient: Option<&str>,
    auto_match: bool,
) -> Result<String> {
    let id = sqlx::query_scalar(
        "INSERT INTO gameday_teams(fixture,owner,name,players,captain,mode,recipient,auto_match)
         SELECT id,$2::uuid,$3,$4,$5,$6,$7::uuid,$8 FROM gameday_fixtures
         WHERE id=$1 AND clock_timestamp()<kickoff AND NOT paired
         ON CONFLICT (fixture,owner) DO NOTHING RETURNING id::text",
    )
    .bind(fixture)
    .bind(owner)
    .bind(name)
    .bind(players)
    .bind(captain)
    .bind(mode)
    .bind(recipient)
    .bind(auto_match)
    .fetch_optional(&mut **tx)
    .await?;
    if let Some(id) = id {
        return Ok(id);
    }
    ensure_open(tx, fixture).await?;
    Err(AuthError(
        StatusCode::CONFLICT,
        "You already entered a team for this fixture",
    ))
}

async fn pair(tx: &mut Transaction<'_, Postgres>, first: &str, second: &str) -> Result<()> {
    sqlx::query(
        "UPDATE gameday_teams SET status='matched',
         opponent=CASE WHEN id=$1::uuid THEN $2::uuid ELSE $1::uuid END
         WHERE id IN ($1::uuid,$2::uuid)",
    )
    .bind(first)
    .bind(second)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

/// Claim one due fixture at a time. All pairings and the completion marker commit
/// together, so a crash can only retry a draw that nobody has seen.
async fn draw(pool: &PgPool) -> Result<bool> {
    let mut tx = pool.begin().await?;
    let fixture: Option<String> = sqlx::query_scalar(
        "SELECT id FROM gameday_fixtures WHERE NOT paired AND NOT entries_pending AND paid_address IS NULL AND kickoff <= clock_timestamp()
         ORDER BY kickoff LIMIT 1 FOR UPDATE SKIP LOCKED",
    )
    .fetch_optional(&mut *tx)
    .await?;
    let Some(fixture) = fixture else {
        return Ok(false);
    };
    let mut teams: Vec<String> = sqlx::query_scalar(
        "SELECT id::text FROM gameday_teams WHERE fixture=$1 AND status='waiting' AND auto_match",
    )
    .bind(&fixture)
    .fetch_all(&mut *tx)
    .await?;
    teams.shuffle(&mut OsRng);
    let pairs = teams.chunks_exact(2);
    if let Some(last) = pairs.remainder().first() {
        sqlx::query("UPDATE gameday_teams SET status='bye' WHERE id=$1::uuid")
            .bind(last)
            .execute(&mut *tx)
            .await?;
    }
    for pair_ids in pairs {
        pair(&mut tx, &pair_ids[0], &pair_ids[1]).await?;
    }
    sqlx::query("UPDATE gameday_teams SET status='expired' WHERE fixture=$1 AND status='waiting'")
        .bind(&fixture)
        .execute(&mut *tx)
        .await?;
    sqlx::query("UPDATE gameday_fixtures SET paired=true WHERE id=$1")
        .bind(&fixture)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(true)
}

pub(super) async fn run(pool: PgPool) {
    loop {
        if funded::reconcile(&pool).await.is_err() {
            eprintln!("GameDay funded projection failed; retrying");
        }
        match draw(&pool).await {
            Ok(true) => continue,
            Ok(false) => {}
            Err(_) => eprintln!("GameDay kickoff draw failed; retrying"),
        }
        tokio::time::sleep(Duration::from_secs(5)).await;
    }
}

#[cfg(test)]
mod tests;
