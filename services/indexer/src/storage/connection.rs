//! PostgreSQL pool creation and migration lifecycle.

use std::{error::Error, time::Duration};

use sqlx::{postgres::PgPoolOptions, PgPool};

/// Creates the shared PostgreSQL pool and applies pending migrations.
///
/// Migrations complete before Solana ingestion begins, preventing the indexer
/// from processing transactions without a compatible storage schema.
///
/// # Inputs
/// PostgreSQL URL supplied by configuration; not logged by this helper.
///
/// # Errors
/// Connection/pool timeout, authentication, migration or schema errors stop startup.
///
/// # Returns
/// A shared pool with at most five connections, ready for source/checkpoint operations.
pub async fn connect(database_url: &str) -> Result<PgPool, Box<dyn Error + Send + Sync>> {
    // One indexer process performs sequential source writes, so a small pool is
    // enough for ingestion plus health/inspection queries without opening an
    // excessive number of PostgreSQL connections during local development.
    let pool = PgPoolOptions::new()
        .max_connections(5)
        .acquire_timeout(Duration::from_secs(10))
        .connect(database_url)
        .await?;

    sqlx::migrate!("./migrations").run(&pool).await?;

    Ok(pool)
}

/// Creates a pool for public API queries: few connections, and a limit on how
/// long one statement may run. Connections open on first use.
///
/// # Inputs
/// PostgreSQL URL and the most connections to hold.
///
/// # Errors
/// An invalid URL. Connection errors surface on the queries themselves.
///
/// # Returns
/// A pool separate from the one ingestion uses.
pub fn connect_api(database_url: &str, connections: u32) -> Result<PgPool, sqlx::Error> {
    PgPoolOptions::new()
        .max_connections(connections)
        .acquire_timeout(Duration::from_secs(3))
        // Set after connecting: some poolers reject it as a startup option.
        .after_connect(|connection, _| {
            Box::pin(async move {
                sqlx::query("SET statement_timeout='4s'")
                    .execute(connection)
                    .await?;
                Ok(())
            })
        })
        .connect_lazy(database_url)
}
