//! Free fantasy contests. The fixture row serializes acceptance and the kickoff draw.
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
             FROM gameday_fixtures WHERE kickoff > now() - interval '7 days'
             ORDER BY (kickoff <= now()), kickoff LIMIT 100",
        )
        .fetch_all(&state.pool)
        .await?;
        return Ok(Json(json!({ "fixtures": fixtures })));
    }
    let user = auth::current(&state.pool, &headers)
        .await?
        .map(|user| user.id);
    match request {
        Request::Fixtures => unreachable!(),
        Request::Board {
            fixture,
            invite,
            after,
        } => board(
            &state.pool,
            &fixture,
            user.as_deref(),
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
        } => {
            let user = user.ok_or_else(auth::signed_out)?;
            let mut tx = state.pool.begin().await?;
            let starters = lock_fixture(&mut tx, &fixture).await?;
            validate(&starters, &name, &players, &captain)?;
            let (mode, recipient, auto_match) = match mode {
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
                    ).bind(friend).bind(&user).fetch_optional(&mut *tx).await?
                        .ok_or(AuthError(StatusCode::BAD_REQUEST, "Choose another player's Outcomia username"))?;
                    ("friend", Some(recipient), auto_match)
                }
            };
            let id = insert_team(
                &mut tx,
                &fixture,
                &user,
                name.trim(),
                &players,
                &captain,
                mode,
                recipient.as_deref(),
                auto_match,
            )
            .await?;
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
            let user = user.ok_or_else(auth::signed_out)?;
            let mut tx = state.pool.begin().await?;
            let starters = lock_fixture(&mut tx, &fixture).await?;
            validate(&starters, &name, &players, &captain)?;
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
            'open', NOT paired AND clock_timestamp() < kickoff, 'score', match_score)
         FROM gameday_fixtures WHERE id=$1",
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
                  END AS opponent
           FROM gameday_teams t JOIN gameday_fixtures f ON f.id=t.fixture
           LEFT JOIN gameday_teams opponent ON t.opponent=opponent.id
           WHERE t.fixture=$1 AND (
             t.owner=$2::uuid OR (t.status='waiting' AND statement_timestamp()<f.kickoff AND (
                 t.mode='pool' OR (t.mode='friend' AND t.recipient=$2::uuid)
                 OR (t.mode='link' AND t.id::text=$3))))
         ), pinned AS (
           SELECT * FROM visible WHERE mine OR id::text IS NOT DISTINCT FROM $3
         ), page AS (
           SELECT * FROM visible WHERE NOT mine AND id::text IS DISTINCT FROM $3
             AND ($4::text IS NULL OR id::text > $4)
           ORDER BY id LIMIT 11
         )
         SELECT id::text, name, players, captain, mode, status, mine, opponent FROM (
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
    let starters =
        sqlx::query_scalar("SELECT starters FROM gameday_fixtures WHERE id=$1 FOR UPDATE")
            .bind(fixture)
            .fetch_optional(&mut **tx)
            .await?
            .ok_or(CLOSED)?;
    ensure_open(tx, fixture).await?;
    Ok(starters)
}

async fn ensure_open(tx: &mut Transaction<'_, Postgres>, fixture: &str) -> Result<()> {
    let open: bool = sqlx::query_scalar(
        "SELECT NOT paired AND clock_timestamp() < kickoff FROM gameday_fixtures WHERE id=$1",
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
        "SELECT id FROM gameday_fixtures WHERE NOT paired AND kickoff <= clock_timestamp()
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
