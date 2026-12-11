//! Relays only the initialization transaction for an authenticated profile's PDA.
use super::proof::{Proof, APPROVAL_SECONDS, ORIGIN};
use super::{
    compressed_key, load_credential, read_wallet, ProfileWallet, SmartWalletAuth, WalletStatus,
};
use crate::auth::{check_origin, current, signed_out, AuthError, AuthState, Result};
use axum::{
    extract::{DefaultBodyLimit, State},
    http::{header, HeaderMap, StatusCode},
    response::IntoResponse,
    routing::post,
    Json, Router,
};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use serde::Serialize;
use solana_commitment_config::CommitmentConfig;
use solana_keypair::{read_keypair_file, Keypair};
use solana_message::{Message, VersionedMessage};
use solana_pubkey::Pubkey;
use solana_rpc_client::nonblocking::rpc_client::RpcClient;
use solana_rpc_client_api::{
    client_error::ErrorKind,
    config::RpcSendTransactionConfig,
    request::{RpcError, RpcResponseErrorData},
};
use solana_signer::Signer;
use solana_transaction::versioned::VersionedTransaction;
use sqlx::PgPool;
use std::{future::Future, time::Duration};

const RPC_TIMEOUT: Duration = Duration::from_secs(3);
const CLOCK_SYSVAR: Pubkey = Pubkey::from_str_const("SysvarC1ock11111111111111111111111111111111");
// Discriminator plus the serialized Wallet fields of this program release.
const WALLET_ACCOUNT_BYTES: usize = 218;
pub(super) const MAX_RENT_LAMPORTS: u64 = 5_000_000;
const MAX_FEE_LAMPORTS: u64 = 50_000;

pub(crate) struct Sponsor {
    pub(super) key: Keypair,
    daily_limit: i64,
    pub(super) collateral_daily_limit: Option<i64>,
    pub(super) trading_daily_limit: Option<i64>,
}

impl Sponsor {
    /// A dedicated payer and an explicit rolling cap are required to spend SOL.
    pub(crate) fn from_env(
        program: Option<Pubkey>,
        origin: &str,
    ) -> std::result::Result<Option<Self>, String> {
        let path = std::env::var("APP_SMART_WALLET_SPONSOR_KEYPAIR").unwrap_or_default();
        if path.is_empty() {
            return Ok(None);
        }
        if program.is_none() || origin != ORIGIN {
            return Err(format!(
                "Wallet sponsorship requires APP_SMART_WALLET_PROGRAM_ID and APP_ORIGIN={ORIGIN}"
            ));
        }
        let daily_limit: i64 = std::env::var("APP_SMART_WALLET_SPONSOR_DAILY_LIMIT")
            .ok()
            .and_then(|value| value.parse().ok())
            .filter(|value| *value > 0)
            .ok_or("Set APP_SMART_WALLET_SPONSOR_DAILY_LIMIT to a positive count")?;
        let collateral_daily_limit = std::env::var("APP_SMART_WALLET_COLLATERAL_DAILY_LIMIT")
            .ok()
            .filter(|value| !value.is_empty())
            .map(|value| {
                value
                    .parse::<i64>()
                    .ok()
                    .filter(|limit| *limit > 0)
                    .ok_or("Set APP_SMART_WALLET_COLLATERAL_DAILY_LIMIT to a positive count")
            })
            .transpose()?;
        let trading_daily_limit = std::env::var("APP_SMART_WALLET_TRADING_DAILY_LIMIT")
            .ok()
            .filter(|value| !value.is_empty())
            .map(|value| {
                value
                    .parse::<i64>()
                    .ok()
                    .filter(|limit| *limit > 0)
                    .ok_or("Set APP_SMART_WALLET_TRADING_DAILY_LIMIT to a positive count")
            })
            .transpose()?;
        let key =
            read_keypair_file(path).map_err(|_| "Unable to load the wallet sponsor keypair")?;
        Ok(Some(Self {
            key,
            daily_limit,
            collateral_daily_limit,
            trading_daily_limit,
        }))
    }
}

fn unavailable() -> AuthError {
    AuthError(
        StatusCode::SERVICE_UNAVAILABLE,
        "Wallet sponsorship is unavailable",
    )
}

pub(super) async fn within<T, E>(
    request: impl Future<Output = std::result::Result<T, E>>,
) -> Result<T> {
    tokio::time::timeout(RPC_TIMEOUT, request)
        .await
        .map_err(|_| unavailable())?
        .map_err(|_| unavailable())
}

pub(super) async fn finalized_height(rpc: &RpcClient) -> Result<i64> {
    let height =
        within(rpc.get_block_height_with_commitment(CommitmentConfig::finalized())).await?;
    height.try_into().map_err(|_| unavailable())
}

pub(super) async fn pending(pool: &PgPool, rpc: &RpcClient, wallet: &Pubkey) -> Result<bool> {
    let previous: Option<i64> = sqlx::query_scalar(
        "SELECT MAX(last_valid_height) FROM smart_wallet_enrollments WHERE wallet=$1 AND NOT preflight_rejected",
    )
    .bind(wallet.to_string())
    .fetch_one(pool)
    .await?;
    match previous {
        Some(height) => Ok(finalized_height(rpc).await? <= height),
        None => Ok(false),
    }
}

async fn wallet<'a>(
    state: &'a AuthState,
    headers: &HeaderMap,
) -> Result<(&'a SmartWalletAuth, ProfileWallet, String)> {
    let profile = profile(state, headers).await?;
    if profile.0.sponsor.is_none() {
        return Err(AuthError(
            StatusCode::NOT_FOUND,
            "Sponsored wallet enrollment is unavailable",
        ));
    }
    Ok(profile)
}

pub(super) async fn profile<'a>(
    state: &'a AuthState,
    headers: &HeaderMap,
) -> Result<(&'a SmartWalletAuth, ProfileWallet, String)> {
    check_origin(state, headers)?;
    let config = state.smart_wallet.as_ref().ok_or(AuthError(
        StatusCode::NOT_FOUND,
        "Mobile wallets are unavailable",
    ))?;
    let user = current(&state.pool, headers)
        .await?
        .ok_or_else(signed_out)?;
    let credential = load_credential(state, &user.id)
        .await?
        .ok_or(AuthError(StatusCode::CONFLICT, "Add a passkey first"))?;
    let key = compressed_key(&credential).ok_or(AuthError(
        StatusCode::CONFLICT,
        "Mobile wallets require a P-256 passkey",
    ))?;
    let profile_wallet =
        ProfileWallet::derive(&config.program, credential.cred_id().as_slice(), key);
    Ok((
        config,
        profile_wallet,
        URL_SAFE_NO_PAD.encode(credential.cred_id().as_slice()),
    ))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct EnrollmentOptions {
    program: String,
    wallet: String,
    credential_id: String,
    compressed_key: String,
    payload: String,
    expires_at: i64,
}

async fn options(State(state): State<AuthState>, headers: HeaderMap) -> Result<impl IntoResponse> {
    let (config, wallet, credential_id) = wallet(&state, &headers).await?;
    Ok((
        [(header::CACHE_CONTROL, "no-store")],
        Json(EnrollmentOptions {
            program: config.program.to_string(),
            wallet: wallet.config.to_string(),
            credential_id,
            compressed_key: URL_SAFE_NO_PAD.encode(wallet.passkey),
            payload: URL_SAFE_NO_PAD.encode(wallet.seed),
            expires_at: chain_time(&config.rpc).await? + APPROVAL_SECONDS,
        }),
    ))
}

/// The program checks its Clock sysvar, which can differ from the indexer host.
pub(super) async fn chain_time(rpc: &RpcClient) -> Result<i64> {
    let account =
        within(rpc.get_account_with_commitment(&CLOCK_SYSVAR, CommitmentConfig::confirmed()))
            .await?
            .value
            .ok_or_else(unavailable)?;
    // Clock serializes four 8-byte fields before unix_timestamp.
    let bytes = account.data.get(32..40).ok_or_else(unavailable)?;
    Ok(i64::from_le_bytes(
        bytes.try_into().map_err(|_| unavailable())?,
    ))
}

/// Serializes reservation writes across indexer instances. Expired blockhashes
/// can be retried, while ambiguous deliveries use the original reservation.
async fn reserve(
    pool: &PgPool,
    wallet: &Pubkey,
    signature: &str,
    height: i64,
    last_valid: i64,
    limit: i64,
) -> Result<bool> {
    let mut tx = pool.begin().await?;
    sqlx::query("SELECT pg_advisory_xact_lock(583494601)")
        .execute(&mut *tx)
        .await?;
    let exists: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM smart_wallet_enrollments WHERE wallet=$1 AND last_valid_height >= $2 AND NOT preflight_rejected)",
    ).bind(wallet.to_string()).bind(height).fetch_one(&mut *tx).await?;
    if exists {
        return Ok(false);
    }
    let used: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM smart_wallet_enrollments WHERE created_at > NOW() - INTERVAL '24 hours'",
    ).fetch_one(&mut *tx).await?;
    if used >= limit {
        return Err(AuthError(
            StatusCode::TOO_MANY_REQUESTS,
            "Wallet enrollment fee budget reached. Try again later.",
        ));
    }
    sqlx::query("DELETE FROM smart_wallet_enrollments WHERE created_at < NOW() - INTERVAL '2 days' AND last_valid_height < $1")
        .bind(height).execute(&mut *tx).await?;
    sqlx::query("INSERT INTO smart_wallet_enrollments (wallet,signature,last_valid_height) VALUES($1,$2,$3)")
        .bind(wallet.to_string()).bind(signature).bind(last_valid).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(true)
}

async fn submit(
    State(state): State<AuthState>,
    headers: HeaderMap,
    Json(proof): Json<Proof>,
) -> Result<impl IntoResponse> {
    let (config, wallet, _) = wallet(&state, &headers).await?;
    let sponsor = config.sponsor.as_ref().ok_or_else(unavailable)?;
    // The sponsor signs the system transfer and pays the network fee. The wallet
    // program sees only the fresh rent payer, which receives the exact rent.
    let rent_payer = Keypair::new();
    let instructions = proof.instructions(
        config.program,
        &wallet,
        rent_payer.pubkey(),
        chain_time(&config.rpc).await?,
    )?;
    let (height, (blockhash, last_valid), rent) = tokio::try_join!(
        finalized_height(&config.rpc),
        within(
            config
                .rpc
                .get_latest_blockhash_with_commitment(CommitmentConfig::finalized())
        ),
        within(
            config
                .rpc
                .get_minimum_balance_for_rent_exemption(WALLET_ACCOUNT_BYTES)
        ),
    )?;
    let status = read_wallet(config, &wallet).await?;
    if matches!(status, WalletStatus::Ready { .. }) {
        return Ok(([(header::CACHE_CONTROL, "no-store")], Json(status)));
    }
    if rent > MAX_RENT_LAMPORTS {
        return Err(unavailable());
    }
    let fund = solana_system_interface::instruction::transfer(
        &sponsor.key.pubkey(),
        &rent_payer.pubkey(),
        rent,
    );
    let [verification, initialize] = instructions;
    let message = Message::new_with_blockhash(
        &[fund, verification, initialize],
        Some(&sponsor.key.pubkey()),
        &blockhash,
    );
    let transaction =
        checked_transaction(&config.rpc, message, &[&sponsor.key, &rent_payer]).await?;
    let signature = transaction.signatures[0].to_string();
    if reserve(
        &state.pool,
        &wallet.config,
        &signature,
        height,
        last_valid.try_into().map_err(|_| unavailable())?,
        sponsor.daily_limit,
    )
    .await?
    {
        // The signed transaction is fixed to enrollment. Preflight stays enabled.
        // A timeout can occur after broadcast, so preserve the reservation either way.
        if preflight_rejected(&config.rpc, &transaction).await {
            sqlx::query(
                "UPDATE smart_wallet_enrollments SET preflight_rejected=TRUE WHERE signature=$1",
            )
            .bind(&signature)
            .execute(&state.pool)
            .await?;
            return Err(AuthError(
                StatusCode::UNPROCESSABLE_ENTITY,
                "Solana rejected the enrollment. Try again.",
            ));
        }
    }
    Ok((
        [(header::CACHE_CONTROL, "no-store")],
        Json(WalletStatus::Pending),
    ))
}

/// Applies the same packet and fee limits to every sponsored wallet action.
pub(super) async fn checked_transaction(
    rpc: &RpcClient,
    message: Message,
    signers: &[&Keypair],
) -> Result<VersionedTransaction> {
    if within(rpc.get_fee_for_message(&message)).await? > MAX_FEE_LAMPORTS {
        return Err(unavailable());
    }
    let transaction = VersionedTransaction::try_new(VersionedMessage::Legacy(message), signers)
        .map_err(|_| unavailable())?;
    if wincode::serialize(&transaction)
        .map_err(|_| unavailable())?
        .len()
        > 1_232
    {
        return Err(AuthError(
            StatusCode::BAD_REQUEST,
            "Wallet transaction exceeds the packet size limit",
        ));
    }
    Ok(transaction)
}

/// Only a definite preflight rejection releases the in-flight reservation.
pub(super) async fn preflight_rejected(
    rpc: &RpcClient,
    transaction: &VersionedTransaction,
) -> bool {
    let result = tokio::time::timeout(
        RPC_TIMEOUT,
        rpc.send_transaction_with_config(
            transaction,
            RpcSendTransactionConfig {
                preflight_commitment: Some(CommitmentConfig::confirmed().commitment),
                ..Default::default()
            },
        ),
    )
    .await;
    matches!(result, Ok(Err(error)) if matches!(error.kind(), ErrorKind::RpcError(
        RpcError::RpcResponseError { data: RpcResponseErrorData::SendTransactionPreflightFailure(_), .. }
    )))
}

pub(super) fn routes() -> Router<AuthState> {
    Router::new()
        .route("/auth/smart-wallet/enroll/options", post(options))
        .route("/auth/smart-wallet/enroll", post(submit))
        .layer(DefaultBodyLimit::max(2_048))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[sqlx::test(migrations = "./migrations")]
    #[ignore = "requires isolated PostgreSQL"]
    async fn enrollment_reservations_serialize_and_bound_spend(pool: PgPool) {
        let wallet = Pubkey::new_unique();
        let (left, right) = tokio::join!(
            reserve(&pool, &wallet, "left", 10, 20, 2),
            reserve(&pool, &wallet, "right", 10, 20, 2),
        );
        assert_ne!(left.unwrap(), right.unwrap());
        // An expired attempt can be retried but still counts toward the cap.
        assert!(reserve(&pool, &wallet, "retry", 21, 30, 2).await.unwrap());
        let error = reserve(&pool, &Pubkey::new_unique(), "other", 21, 30, 2)
            .await
            .unwrap_err();
        assert_eq!(error.0, StatusCode::TOO_MANY_REQUESTS);
    }
}
