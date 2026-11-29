//! Admission limits for the public API: what one caller may hold at a time.
//!
//! Callers behind the app's proxy are limited by browser IP. All other callers
//! share one budget, which is small when the proxy is configured, because the
//! app's own traffic then never uses it.
use crate::auth::{self, AuthState};
use axum::http::HeaderMap;
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::sync::{OwnedSemaphorePermit, Semaphore};

/// How long a request waits for a free place before it is refused.
const WAIT: Duration = Duration::from_secs(2);

#[derive(Clone, Copy)]
struct Sizes {
    client: usize,
    /// Callers without a proxy identity, when the proxy is configured.
    direct: usize,
    /// The same callers when it is not: everyone, including the app.
    open: usize,
    total: usize,
}
const QUERIES: Sizes = Sizes {
    client: 8,
    direct: 4,
    open: 64,
    total: 128,
};
const STREAMS: Sizes = Sizes {
    client: 20,
    direct: 20,
    open: 1000,
    total: 2000,
};

/// Places held by callers; dropping a `Place` gives it back.
#[derive(Clone)]
pub struct Gate {
    sizes: Sizes,
    total: Arc<Semaphore>,
    callers: Arc<Mutex<HashMap<String, Arc<Semaphore>>>>,
}
pub struct Place {
    _caller: OwnedSemaphorePermit,
    _total: OwnedSemaphorePermit,
}
impl Gate {
    fn new(sizes: Sizes) -> Self {
        Self {
            sizes,
            total: Arc::new(Semaphore::new(sizes.total)),
            callers: Arc::default(),
        }
    }
    pub fn queries() -> Self {
        Self::new(QUERIES)
    }
    pub fn streams() -> Self {
        Self::new(STREAMS)
    }

    fn caller(&self, auth: &AuthState, headers: &HeaderMap) -> Arc<Semaphore> {
        let (key, size) = match auth::forwarded_ip(auth, headers) {
            Some(ip) => (ip.to_string(), self.sizes.client),
            None if auth.proxy_secret.is_some() => (String::new(), self.sizes.direct),
            None => (String::new(), self.sizes.open),
        };
        let mut callers = self.callers.lock().expect("caller map");
        // Forget idle callers so the map stays as small as the live traffic.
        if callers.len() >= 4096 {
            callers.retain(|_, places| Arc::strong_count(places) > 1);
        }
        Arc::clone(
            callers
                .entry(key)
                .or_insert_with(|| Arc::new(Semaphore::new(size))),
        )
    }

    /// Returns: a place, or `None` when none frees up within `WAIT`.
    pub async fn enter(&self, auth: &AuthState, headers: &HeaderMap) -> Option<Place> {
        let caller = self.caller(auth, headers);
        tokio::time::timeout(WAIT, async {
            // The caller's own place first, so its queue never fills the total.
            let caller = caller.acquire_owned().await.ok()?;
            let total = Arc::clone(&self.total).acquire_owned().await.ok()?;
            Some(Place {
                _caller: caller,
                _total: total,
            })
        })
        .await
        .ok()
        .flatten()
    }
}

/// Checks a document before validation.
/// Errors: it cannot be parsed or defines named fragments. Validation expands
/// fragments at every use, so a short document could cost exponential time.
pub fn check_document(
    request: &mut async_graphql::Request,
) -> Result<&async_graphql::parser::types::ExecutableDocument, async_graphql::ServerError> {
    let document = request.parsed_query()?;
    if !document.fragments.is_empty() {
        return Err(async_graphql::ServerError::new(
            "Named fragments are not supported",
            None,
        ));
    }
    Ok(document)
}

#[cfg(test)]
mod tests {
    use super::*;
    const SECRET: &str = "0123456789abcdef0123456789abcdef";

    fn auth(secret: Option<&str>) -> AuthState {
        let pool = sqlx::postgres::PgPoolOptions::new()
            .connect_lazy("postgres://localhost/none")
            .unwrap();
        auth::state(pool, "http://localhost:3000")
            .unwrap()
            .with_proxy_secret(secret.map(str::to_owned))
            .unwrap()
    }
    fn proxied(ip: &str) -> HeaderMap {
        let mut headers = HeaderMap::new();
        headers.insert(auth::CLIENT_IP_HEADER, ip.parse().unwrap());
        headers.insert(auth::PROXY_TOKEN_HEADER, SECRET.parse().unwrap());
        headers
    }
    async fn fill(gate: &Gate, auth: &AuthState, headers: &HeaderMap, n: usize) -> Vec<Place> {
        let mut held = vec![];
        for _ in 0..n {
            held.push(gate.enter(auth, headers).await.expect("a free place"));
        }
        held
    }

    #[tokio::test]
    async fn one_caller_cannot_take_another_callers_places() {
        let (gate, auth) = (Gate::queries(), auth(Some(SECRET)));
        let held = fill(&gate, &auth, &proxied("192.0.2.1"), QUERIES.client).await;
        assert!(gate.enter(&auth, &proxied("192.0.2.1")).await.is_none());
        assert!(gate.enter(&auth, &proxied("192.0.2.2")).await.is_some());
        drop(held);
        assert!(gate.enter(&auth, &proxied("192.0.2.1")).await.is_some());
    }

    #[tokio::test]
    async fn direct_callers_share_one_small_budget() {
        let (gate, auth) = (Gate::queries(), auth(Some(SECRET)));
        let mut forged = HeaderMap::new();
        forged.insert(auth::CLIENT_IP_HEADER, "192.0.2.9".parse().unwrap());
        let _held = fill(&gate, &auth, &HeaderMap::new(), QUERIES.direct).await;
        assert!(gate.enter(&auth, &forged).await.is_none());
        assert!(gate.enter(&auth, &proxied("192.0.2.1")).await.is_some());
    }

    #[tokio::test]
    async fn without_a_proxy_secret_everyone_shares_the_open_budget() {
        let (gate, auth) = (Gate::queries(), auth(None));
        let _held = fill(&gate, &auth, &HeaderMap::new(), QUERIES.open).await;
        assert!(gate.enter(&auth, &HeaderMap::new()).await.is_none());
    }
}
