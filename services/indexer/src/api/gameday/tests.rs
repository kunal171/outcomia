use super::*;
use axum::{
    body::{to_bytes, Body},
    http::Request as HttpRequest,
};
use tower::ServiceExt;

async fn call(app: &Router, user: &str, input: Value) -> (StatusCode, Value) {
    let response = app
        .clone()
        .oneshot(
            HttpRequest::post("/gameday/teams")
                .header("origin", "http://localhost:3000")
                .header("content-type", "application/json")
                .header("cookie", format!("outcomia_session={user}"))
                .body(Body::from(input.to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    let status = response.status();
    let body = to_bytes(response.into_body(), 65536).await.unwrap();
    (status, serde_json::from_slice(&body).unwrap())
}

#[sqlx::test(migrations = "./migrations")]
#[ignore = "requires isolated PostgreSQL"]
async fn invites_acceptance_race_and_kickoff_draw(pool: PgPool) {
    for user in [
        "host",
        "friend",
        "bystander",
        "fourth",
        "fifth",
        "sixth",
        "seventh",
        "eighth",
    ] {
        let owner: String = sqlx::query_scalar(
            "INSERT INTO users(wallet_address, verified_at) VALUES($1, now()) RETURNING id::text",
        )
        .bind(user)
        .fetch_one(&pool)
        .await
        .unwrap();
        sqlx::query("INSERT INTO profiles(user_id,wallet,username) VALUES($1::uuid,$2,$2)")
            .bind(&owner)
            .bind(user)
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query(
            "INSERT INTO user_sessions(token_hash,user_id,expires_at) VALUES($1,$2::uuid,now()+interval '1 hour')",
        ).bind(auth::hash(user)).bind(owner).execute(&pool).await.unwrap();
    }
    let positions = [
        "GK", "DEF", "DEF", "DEF", "DEF", "MID", "MID", "MID", "FWD", "FWD", "FWD",
    ];
    let starters: Vec<_> = ["home", "away"].into_iter().flat_map(|club| {
        positions.into_iter().enumerate().map(move |(i, position)| {
            json!({"id": format!("{club}-{i}"), "name": format!("Player {i}"), "number": i+1, "club": club, "position": position})
        })
    }).collect();
    sqlx::query("INSERT INTO gameday_fixtures(id,title,kickoff,starters) VALUES('fixture','Test fixture',now()+interval '1 hour',$1)")
        .bind(json!(starters)).execute(&pool).await.unwrap();
    let app = router(auth::state(pool.clone(), "http://localhost:3000").unwrap());
    let players: Vec<_> = (0..11).map(|i| format!("home-{i}")).collect();
    let entry = |name: &str, mode: &str, opt_in: bool| {
        json!({
            "action": "enter", "fixture": "fixture", "name": name,
            "players": players, "captain": "home-0", "mode": mode,
            "friend": "friend", "auto_match": opt_in,
        })
    };
    let accept = |challenge: &Value| {
        json!({
            "action": "accept", "fixture": "fixture", "challenge": challenge,
            "name": "Responder", "players": players, "captain": "home-0",
        })
    };
    let board = |invite: &Value| json!({"action": "board", "fixture": "fixture", "invite": invite});

    let mut invalid = entry("Invalid", "pool", false);
    invalid["players"][0] = json!("away-6");
    assert_eq!(call(&app, "host", invalid).await.0, StatusCode::BAD_REQUEST);

    let (status, direct) = call(&app, "host", entry("Direct", "friend", false)).await;
    assert_eq!(status, StatusCode::OK, "{direct}");
    let direct = &direct["id"];
    let (_, guest_board) = call(&app, "bystander", board(direct)).await;
    assert_eq!(guest_board["teams"], json!([]));
    let (_, friend_board) = call(&app, "friend", board(&Value::Null)).await;
    assert_eq!(friend_board["teams"][0]["id"], *direct);
    assert_eq!(
        call(&app, "bystander", accept(direct)).await.0,
        StatusCode::NOT_FOUND
    );
    assert_eq!(call(&app, "friend", accept(direct)).await.0, StatusCode::OK);

    let (status, link) = call(&app, "bystander", entry("Link", "link", false)).await;
    assert_eq!(status, StatusCode::OK, "{link}");
    let link = &link["id"];
    let (_, public) = call(&app, "", board(&Value::Null)).await;
    assert_eq!(public["teams"], json!([]));
    let (_, shared) = call(&app, "", board(link)).await;
    assert_eq!(shared["teams"][0]["id"], *link);
    assert_eq!(
        call(&app, "bystander", accept(link)).await.0,
        StatusCode::NOT_FOUND
    );
    let (first, second) = tokio::join!(
        call(&app, "fourth", accept(link)),
        call(&app, "fifth", accept(link)),
    );
    let loser = match (first.0, second.0) {
        (StatusCode::OK, StatusCode::NOT_FOUND) => "fifth",
        (StatusCode::NOT_FOUND, StatusCode::OK) => "fourth",
        other => panic!("exactly one acceptance must commit, got {other:?}"),
    };

    for (user, mode, opt_in) in [
        (loser, "pool", false),
        ("sixth", "pool", false),
        ("seventh", "link", true),
        ("eighth", "link", false),
    ] {
        let (status, result) = call(&app, user, entry(user, mode, opt_in)).await;
        assert_eq!(status, StatusCode::OK, "{result}");
    }
    let (_, public) = call(&app, "", board(&Value::Null)).await;
    assert_eq!(public["teams"].as_array().unwrap().len(), 2);

    sqlx::query("UPDATE gameday_fixtures SET kickoff=now() WHERE id='fixture'")
        .execute(&pool)
        .await
        .unwrap();
    assert_eq!(
        call(&app, loser, accept(link)).await.0,
        StatusCode::CONFLICT
    );
    let (a, b) = tokio::join!(draw(&pool), draw(&pool));
    assert_ne!(a.ok(), b.ok());
    assert!(!draw(&pool).await.ok().unwrap());
    let counts: Vec<(String, i64)> = sqlx::query_as(
        "SELECT status, count(*) FROM gameday_teams GROUP BY status ORDER BY status",
    )
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(
        counts,
        vec![
            ("bye".into(), 1),
            ("expired".into(), 1),
            ("matched".into(), 6)
        ]
    );
    let paired: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM gameday_teams a JOIN gameday_teams b ON a.opponent=b.id
         WHERE b.opponent=a.id AND a.owner<>b.owner",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(paired, 6);
    sqlx::query("UPDATE gameday_fixtures SET score_revision=1, match_score=$1 WHERE id='fixture'")
        .bind(json!({"state":"final","home":1,"away":0,"points":{"home-0":5}}))
        .execute(&pool)
        .await
        .unwrap();
    let (_, result) = call(&app, "host", board(&Value::Null)).await;
    assert_eq!(result["fixture"]["score"]["state"], "final");
    assert_eq!(result["teams"][0]["opponent"]["name"], "Responder");
    assert_eq!(result["teams"][0]["opponent"]["captain"], "home-0");
    let (_, guest) = call(&app, "", board(&Value::Null)).await;
    assert_eq!(guest["teams"], json!([]));
}

#[sqlx::test(migrations = "./migrations")]
#[ignore = "requires isolated PostgreSQL"]
async fn managed_schedule_hides_staged_entry_and_unverified_archives(pool: PgPool) {
    sqlx::query(
        "INSERT INTO gameday_schedule(id,title,competition,kickoff,home_id,away_id,scheduled)
         VALUES('af-42','Home v Away','Test League',now()+interval '30 minutes',1,2,true)",
    )
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO gameday_fixtures(id,title,kickoff,starters,entries_pending,automated,source_home_id,source_away_id)
         SELECT id,title,kickoff,to_jsonb(array_fill('{}'::jsonb,ARRAY[22])),true,true,home_id,away_id
         FROM gameday_schedule",
    )
    .execute(&pool)
    .await
    .unwrap();
    let app = router(auth::state(pool.clone(), "http://localhost:3000").unwrap());
    let list = json!({"action":"fixtures"});
    let board = json!({"action":"board","fixture":"af-42"});
    let (status, staged) = call(&app, "", list.clone()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(staged["schedule"][0]["id"], "af-42");
    assert_eq!(staged["fixtures"], json!([]));
    assert_eq!(call(&app, "", board.clone()).await.0, StatusCode::NOT_FOUND);
    assert!(!draw(&pool).await.ok().unwrap());
    sqlx::query("UPDATE gameday_fixtures SET entries_pending=false WHERE id='af-42'")
        .execute(&pool)
        .await
        .unwrap();
    let (_, active) = call(&app, "", list.clone()).await;
    assert_eq!(active["fixtures"][0]["id"], "af-42");
    let (_, active_board) = call(&app, "", board.clone()).await;
    assert_eq!(active_board["fixture"]["open"], true);

    sqlx::query("UPDATE gameday_schedule SET scheduled=false WHERE id='af-42'")
        .execute(&pool)
        .await
        .unwrap();
    let (_, closed) = call(&app, "", list).await;
    assert_eq!(closed["fixtures"], json!([]));
    assert_eq!(closed["schedule"], json!([]));
    let (_, closed_board) = call(&app, "", board.clone()).await;
    assert_eq!(closed_board["fixture"]["open"], false);

    let receipt = format!("{}A", "a".repeat(42));
    sqlx::query(
        "INSERT INTO gameday_archives(fixture,kind,body,receipt) VALUES('af-42','kickoff','{}',$1)",
    )
    .bind(&receipt)
    .execute(&pool)
    .await
    .unwrap();
    let (_, pending) = call(&app, "", board.clone()).await;
    assert_eq!(pending["fixture"]["archives"], json!({}));
    sqlx::query(
        "UPDATE gameday_archives SET published_at=now(),sha256=repeat('a',64) WHERE fixture='af-42'",
    )
    .execute(&pool)
    .await
    .unwrap();
    let (_, published) = call(&app, "", board).await;
    assert_eq!(published["fixture"]["archives"]["kickoff"]["id"], receipt);
}
