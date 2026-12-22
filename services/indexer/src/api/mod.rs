//! HTTP transport and service wiring; query logic is grouped in graphql/.
mod gameday;
mod gameday_funded;
mod graphql;
mod limits;
use crate::auth;
use async_graphql::Schema;
use axum::{
    extract::{DefaultBodyLimit, State},
    http::{HeaderMap, StatusCode},
    response::{
        sse::{Event, KeepAlive},
        Sse,
    },
    routing::{get, post},
    Json, Router,
};
use futures_util::{Stream, StreamExt};
use graphql::{Changes, Mutation, Query};
use sqlx::{postgres::PgListener, PgPool};
use std::{convert::Infallible, time::Duration};
use tokio::sync::broadcast;
#[derive(Clone)]
pub struct ApiState {
    pub pool: PgPool,
    /// Serves aggregates, so slow ones cannot hold the connections `pool` needs.
    pub heavy: PgPool,
    pub revisions: broadcast::Sender<String>,
}
type AppSchema = Schema<Query, Mutation, Changes>;
/// Whether the request came from the app's own origin. Cookie-authenticated
/// mutations require it, so another site cannot act for a signed-in user.
#[derive(Clone, Copy)]
pub struct SameOrigin(pub bool);
/// How the session was proven: "solana" or "canton"; empty when signed out.
#[derive(Clone)]
pub struct SignedInWith(pub String);
#[derive(Clone)]
struct HttpState {
    schema: AppSchema,
    auth: auth::AuthState,
    queries: limits::Gate,
    streams: limits::Gate,
}
/// Cap a caller's outstanding requests for each account service.
async fn limit_account_requests(
    State((gate, auth)): State<(limits::Gate, auth::AuthState)>,
    request: axum::extract::Request,
    next: axum::middleware::Next,
) -> axum::response::Response {
    use axum::response::IntoResponse;
    let Some(_place) = gate.enter(&auth, request.headers()).await else {
        return auth::AuthError(
            StatusCode::TOO_MANY_REQUESTS,
            "Too many requests; retry shortly",
        )
        .into_response();
    };
    next.run(request).await
}
/// Streams end after this long; clients reconnect.
const STREAM_LIFETIME: Duration = Duration::from_secs(300);
fn refused(status: StatusCode, message: &str) -> (StatusCode, Json<async_graphql::Response>) {
    (
        status,
        Json(async_graphql::Response::from_errors(vec![
            async_graphql::ServerError::new(message, None),
        ])),
    )
}
fn busy() -> (StatusCode, Json<async_graphql::Response>) {
    refused(
        StatusCode::TOO_MANY_REQUESTS,
        "Too many requests; retry shortly",
    )
}
async fn execute(
    State(state): State<HttpState>,
    headers: HeaderMap,
    Json(mut request): Json<async_graphql::Request>,
) -> (StatusCode, Json<async_graphql::Response>) {
    let Some(_place) = state.queries.enter(&state.auth, &headers).await else {
        return busy();
    };
    if let Err(error) = limits::check_document(&mut request) {
        return graphql_response(async_graphql::Response::from_errors(vec![error]));
    }
    let session = match auth::current_session(&state.auth.pool, &headers).await {
        Ok(session) => session,
        Err(_) => {
            return (
                StatusCode::SERVICE_UNAVAILABLE,
                Json(async_graphql::Response::from_errors(vec![
                    async_graphql::ServerError::new("Indexed data service is unavailable", None),
                ])),
            )
        }
    };
    let same_origin = headers
        .get(axum::http::header::ORIGIN)
        .and_then(|value| value.to_str().ok())
        == Some(state.auth.origin.as_ref());
    let (user, method) = session.map_or((None, String::new()), |s| (Some(s.user), s.method));
    graphql_response(
        state
            .schema
            .execute(
                request
                    .data(user)
                    .data(SignedInWith(method))
                    .data(SameOrigin(same_origin)),
            )
            .await,
    )
}

fn graphql_response(
    mut response: async_graphql::Response,
) -> (StatusCode, Json<async_graphql::Response>) {
    let mut status = StatusCode::OK;
    for error in &mut response.errors {
        if let Some(source) = error
            .source
            .as_ref()
            .and_then(|source| source.downcast_ref::<sqlx::Error>())
        {
            // Clients see a generic message; operators need the cause.
            eprintln!("GraphQL {:?} failed: {source}", error.path);
            status = StatusCode::SERVICE_UNAVAILABLE;
            error.message = "Indexed data service is unavailable".into();
        }
    }
    (status, Json(response))
}
async fn stream(
    State(state): State<HttpState>,
    headers: HeaderMap,
    Json(mut request): Json<async_graphql::Request>,
) -> Result<
    Sse<impl Stream<Item = Result<Event, Infallible>>>,
    (StatusCode, Json<async_graphql::Response>),
> {
    let place = state
        .streams
        .enter(&state.auth, &headers)
        .await
        .ok_or_else(busy)?;
    let document = limits::check_document(&mut request)
        .map_err(|error| refused(StatusCode::BAD_REQUEST, &error.message))?;
    let subscriptions_only = document.operations.iter().all(|(_, operation)| {
        operation.node.ty == async_graphql::parser::types::OperationType::Subscription
    });
    if !subscriptions_only {
        return Err(refused(
            StatusCode::BAD_REQUEST,
            "Only subscriptions can be streamed",
        ));
    }
    let stream = state
        .schema
        .execute_stream(request)
        .take_until(tokio::time::sleep(STREAM_LIFETIME))
        .map(move |response| {
            // Held until the stream ends, so it counts as open until then.
            let _place = &place;
            Ok(Event::default()
                .json_data(response)
                .expect("GraphQL response"))
        });
    Ok(Sse::new(stream).keep_alive(KeepAlive::new().interval(Duration::from_secs(15))))
}

/// The canonical app can reach the indexer through a Vercel rewrite.
/// Keep the direct-stream admission budget and check origin at the indexer.
async fn live_stream(
    State(state): State<HttpState>,
    headers: HeaderMap,
    Json(request): Json<async_graphql::Request>,
) -> axum::response::Response {
    use axum::response::IntoResponse;
    if auth::check_origin(&state.auth, &headers).is_err() {
        return refused(StatusCode::FORBIDDEN, "Live stream origin mismatch").into_response();
    }
    let mut response = stream(State(state), headers, Json(request))
        .await
        .into_response();
    if response.status() == StatusCode::OK {
        response.headers_mut().insert(
            "x-accel-buffering",
            axum::http::HeaderValue::from_static("no"),
        );
        response.headers_mut().insert(
            "x-outcomia-stream",
            axum::http::HeaderValue::from_static("indexer"),
        );
    }
    response
}
/// Inputs: `pool` for change notifications, `reads` and `heavy` for queries
/// (kept apart from ingestion and from each other), and sign-in state.
pub fn router(pool: PgPool, reads: PgPool, heavy: PgPool, auth: auth::AuthState) -> Router {
    let (revisions, _) = broadcast::channel(64);
    let state = ApiState {
        pool: reads,
        heavy,
        revisions: revisions.clone(),
    };
    let schema = Schema::build(Query::default(), Mutation::default(), Changes)
        .data(state)
        .limit_depth(8)
        .limit_complexity(2500)
        .disable_introspection()
        .finish();
    tokio::spawn(gameday::run(auth.pool.clone()));
    tokio::spawn(async move {
        loop {
            let result = async {
                let mut listener = PgListener::connect_with(&pool).await?;
                listener.listen("outcomia_revisions").await?;
                while let Ok(message) = listener.recv().await {
                    let _ = revisions.send(message.payload().to_owned());
                }
                Ok::<_, sqlx::Error>(())
            }
            .await;
            if result.is_err() {
                let _ = revisions.send("confirmed:0".into());
            }
            tokio::time::sleep(Duration::from_secs(2)).await;
        }
    });
    Router::new()
        .route("/graphql", post(execute))
        .route("/graphql/stream", post(stream))
        .route("/graphql/live", post(live_stream))
        .route("/health/live", get(|| async { StatusCode::OK }))
        .with_state(HttpState {
            schema,
            auth: auth.clone(),
            queries: limits::Gate::queries(),
            streams: limits::Gate::streams(),
        })
        .merge(
            auth::router(auth.clone()).layer(axum::middleware::from_fn_with_state(
                (limits::Gate::queries(), auth.clone()),
                limit_account_requests,
            )),
        )
        .merge(
            gameday::router(auth.clone()).layer(axum::middleware::from_fn_with_state(
                (limits::Gate::queries(), auth),
                limit_account_requests,
            )),
        )
        .layer(DefaultBodyLimit::max(32768))
        .layer(axum::middleware::map_response(
            |mut response: axum::response::Response| async move {
                response.headers_mut().insert(
                    axum::http::header::CACHE_CONTROL,
                    axum::http::HeaderValue::from_static("no-store"),
                );
                response
            },
        ))
}

pub fn schema_sdl() -> String {
    Schema::build(Query::default(), Mutation::default(), Changes)
        .finish()
        .sdl()
}

#[cfg(test)]
mod account_batch_tests;
#[cfg(test)]
mod club_application_tests;
#[cfg(test)]
mod tests;
