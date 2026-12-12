//! Passkey approvals and a bounded fee relay for public binary trading.
mod relay;

use super::{
    collateral::{discriminator, pending, reserve, Plan, MINT},
    enroll::{
        chain_time, checked_transaction, finalized_height, preflight_rejected, profile, within,
        Sponsor, MAX_RENT_LAMPORTS,
    },
    proof::{
        Proof, VerifiedApproval, WalletAction, APPROVAL_SECONDS, INSTRUCTIONS_SYSVAR,
        SYSTEM_PROGRAM,
    },
    ProfileWallet, SmartWalletAuth, WalletConfig,
};
use crate::auth::{AuthError, AuthState, Result};
use axum::{
    extract::{DefaultBodyLimit, State},
    http::{header, HeaderMap, StatusCode},
    response::IntoResponse,
    routing::{get, post},
    Json, Router,
};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use borsh::BorshSerialize;
use serde::Deserialize;
use serde_json::json;
use sha2::{Digest, Sha256};
use solana_commitment_config::CommitmentConfig;
use solana_instruction::{AccountMeta, Instruction};
use solana_message::Message;
use solana_pubkey::Pubkey;
use solana_signer::Signer;
use solana_transaction::versioned::VersionedTransaction;

const SESSION_SECONDS: i64 = 540;
const POSITION_BYTES: usize = 8 + 32 + 32 + 6 * 8 + 1;

fn unavailable() -> AuthError {
    AuthError(
        StatusCode::SERVICE_UNAVAILABLE,
        "Mobile trading sponsorship is unavailable",
    )
}

fn conflict(message: &'static str) -> AuthError {
    AuthError(StatusCode::CONFLICT, message)
}

fn response(body: serde_json::Value) -> impl IntoResponse {
    ([(header::CACHE_CONTROL, "no-store")], Json(body))
}

fn sponsor(config: &SmartWalletAuth) -> Result<(&Sponsor, i64)> {
    config
        .sponsor
        .as_deref()
        .and_then(|sponsor| Some((sponsor, sponsor.trading_daily_limit?)))
        .ok_or_else(unavailable)
}

async fn settings(config: &SmartWalletAuth, wallet: &ProfileWallet) -> Result<WalletConfig> {
    let account = within(
        config
            .rpc
            .get_account_with_commitment(&wallet.config, CommitmentConfig::finalized()),
    )
    .await?
    .value
    .filter(|row| row.owner == config.program && !row.executable)
    .ok_or(conflict("Create your mobile wallet first"))?;
    wallet.check_config(&account.data).map_err(conflict)
}

fn require_classical(settings: &WalletConfig) -> Result<()> {
    if settings.falcon_key != Pubkey::default() {
        return Err(conflict(
            "This wallet requires Falcon-512 approval as well as a passkey",
        ));
    }
    Ok(())
}

/// Read the canonical public book and verify its kind and collateral before
/// sponsoring an order or a new position.
async fn binary_book(config: &SmartWalletAuth, market: &Pubkey) -> Result<Pubkey> {
    let book = Pubkey::find_program_address(&[b"shared_book", market.as_ref()], &config.exchange).0;
    let account = within(
        config
            .rpc
            .get_account_with_commitment(&book, CommitmentConfig::finalized()),
    )
    .await?
    .value
    .filter(|row| row.owner == config.exchange && !row.executable)
    .ok_or(conflict("This market has no public binary book"))?;
    // Discriminator, market, authority, kind, base mint, quote mint.
    if account.data.get(..8) != Some(discriminator("account:SharedBook").as_slice())
        || account.data.get(8..40) != Some(market.as_ref())
        || account.data.get(72) != Some(&1)
        || account.data.get(105..137) != Some(MINT.as_ref())
    {
        return Err(conflict(
            "Mobile trading requires a public test USDC binary book",
        ));
    }
    Ok(book)
}

fn position(config: &SmartWalletAuth, market: &Pubkey, authority: &Pubkey) -> Pubkey {
    Pubkey::find_program_address(
        &[b"prediction_position", market.as_ref(), authority.as_ref()],
        &config.exchange,
    )
    .0
}

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
enum Request {
    Start {
        session: String,
        session_expires_at: Option<i64>,
    },
    End,
    Position {
        market: String,
    },
}

enum Operation {
    Start { session: Pubkey, expires_at: i64 },
    End,
    Position(Plan),
}

impl Operation {
    async fn from_request(
        request: Request,
        config: &SmartWalletAuth,
        wallet: &ProfileWallet,
        now: i64,
        offering: bool,
    ) -> Result<Self> {
        match request {
            Request::Start {
                session,
                session_expires_at,
            } => {
                let session: Pubkey = session
                    .parse()
                    .map_err(|_| conflict("Invalid trading key"))?;
                let expires_at = if offering {
                    now + SESSION_SECONDS
                } else {
                    session_expires_at.ok_or(conflict("Missing trading session expiry"))?
                };
                if session == Pubkey::default()
                    || session == sponsor(config)?.0.key.pubkey()
                    || !session.is_on_curve()
                    || expires_at <= now
                    || expires_at > now + SESSION_SECONDS
                {
                    return Err(conflict("Invalid trading key or expiry"));
                }
                Ok(Self::Start {
                    session,
                    expires_at,
                })
            }
            Request::End => Ok(Self::End),
            Request::Position { market } => {
                let market = market.parse().map_err(|_| conflict("Invalid market"))?;
                binary_book(config, &market).await?;
                let position = position(config, &market, &wallet.authority);
                Ok(Self::Position(Plan {
                    bytes: discriminator("global:initialize_prediction_position").to_vec(),
                    accounts: vec![
                        AccountMeta::new_readonly(market, false),
                        AccountMeta::new(position, false),
                        AccountMeta::new_readonly(SYSTEM_PROGRAM, false),
                    ],
                }))
            }
        }
    }

    fn action(&self, nonce: u64) -> WalletAction {
        let (kind, payload) = match self {
            Self::Start {
                session,
                expires_at,
            } => {
                let mut digest = Sha256::new();
                digest.update(session.as_ref());
                digest.update(expires_at.to_le_bytes());
                (1, digest.finalize().into())
            }
            Self::End => (2, [0; 32]),
            Self::Position(plan) => return plan.action(nonce),
        };
        WalletAction {
            nonce,
            kind,
            payload,
        }
    }

    async fn instruction(
        self,
        config: &SmartWalletAuth,
        wallet: &ProfileWallet,
        approval: VerifiedApproval,
    ) -> Result<Instruction> {
        let mut data = match self {
            Self::Start {
                session,
                expires_at,
            } => {
                let mut data = discriminator("global:authorize_trades").to_vec();
                data.extend_from_slice(session.as_ref());
                data.extend_from_slice(&expires_at.to_le_bytes());
                data
            }
            Self::End => discriminator("global:revoke_trades").to_vec(),
            Self::Position(plan) => return plan.instruction(config, wallet, approval),
        };
        approval.serialize(&mut data).map_err(|_| unavailable())?;
        Ok(Instruction {
            program_id: config.program,
            accounts: vec![
                AccountMeta::new(wallet.config, false),
                AccountMeta::new_readonly(INSTRUCTIONS_SYSVAR, false),
            ],
            data,
        })
    }
}

async fn rent_transfer(
    config: &SmartWalletAuth,
    wallet: &ProfileWallet,
    accounts: &[(Pubkey, usize)],
) -> Result<Option<Instruction>> {
    if accounts.is_empty() {
        return Ok(None);
    }
    let mut keys: Vec<_> = accounts.iter().map(|pair| pair.0).collect();
    keys.push(wallet.authority);
    let snapshot = within(
        config
            .rpc
            .get_multiple_accounts_with_commitment(&keys, CommitmentConfig::finalized()),
    )
    .await?
    .value;
    let (authority, current) = snapshot.split_last().ok_or_else(unavailable)?;
    let mut rent = 0u64;
    for (account, (_, space)) in current.iter().zip(accounts) {
        let prefund = match account {
            Some(row) if row.owner == config.exchange => continue,
            Some(row) if row.owner == SYSTEM_PROGRAM && row.data.is_empty() => row.lamports,
            None => 0,
            _ => return Err(conflict("Unexpected exchange account owner")),
        };
        rent = rent
            .checked_add(
                within(config.rpc.get_minimum_balance_for_rent_exemption(*space))
                    .await?
                    .saturating_sub(prefund),
            )
            .ok_or_else(unavailable)?;
    }
    if rent > MAX_RENT_LAMPORTS {
        return Err(unavailable());
    }
    let needed = rent.saturating_sub(authority.as_ref().map_or(0, |row| row.lamports));
    Ok((needed > 0).then(|| {
        solana_system_interface::instruction::transfer(
            &sponsor(config)
                .expect("checked trading sponsorship")
                .0
                .key
                .pubkey(),
            &wallet.authority,
            needed,
        )
    }))
}

async fn status(State(state): State<AuthState>, headers: HeaderMap) -> Result<impl IntoResponse> {
    let (config, wallet, _) = profile(&state, &headers).await?;
    let (settings, now) = tokio::try_join!(settings(config, &wallet), chain_time(&config.rpc))?;
    let pending = pending(&state.pool, config, &wallet, settings.nonce).await?;
    Ok(response(json!({
        "sponsorEnabled": sponsor(config).is_ok(),
        "collateralSponsorEnabled": super::collateral::available(config).is_some(),
        "program": config.program.to_string(),
        "wallet": wallet.config.to_string(),
        "authority": wallet.authority.to_string(),
        "nonce": settings.nonce.to_string(),
        "hybrid": settings.falcon_key != Pubkey::default(),
        "session": (settings.session != Pubkey::default()).then(|| settings.session.to_string()),
        "sessionExpiresAt": settings.session_expires_at,
        "chainTime": now,
        "pending": pending,
    })))
}

async fn options(
    State(state): State<AuthState>,
    headers: HeaderMap,
    Json(request): Json<Request>,
) -> Result<impl IntoResponse> {
    let (config, wallet, credential_id) = profile(&state, &headers).await?;
    sponsor(config)?;
    let (settings, now) = tokio::try_join!(settings(config, &wallet), chain_time(&config.rpc))?;
    require_classical(&settings)?;
    if pending(&state.pool, config, &wallet, settings.nonce).await? {
        return Err(conflict("A wallet update is still pending"));
    }
    let operation = Operation::from_request(request, config, &wallet, now, true).await?;
    let action = operation.action(settings.nonce);
    Ok(response(json!({
        "program": config.program.to_string(),
        "wallet": wallet.config.to_string(),
        "credentialId": credential_id,
        "compressedKey": URL_SAFE_NO_PAD.encode(wallet.passkey),
        "payload": URL_SAFE_NO_PAD.encode(action.payload),
        "nonce": settings.nonce.to_string(),
        "expiresAt": now + APPROVAL_SECONDS,
        "sessionExpiresAt": match operation { Operation::Start { expires_at, .. } => Some(expires_at), _ => None },
    })))
}

#[derive(Deserialize)]
struct Submit {
    action: Request,
    proof: Proof,
}

async fn submit(
    State(state): State<AuthState>,
    headers: HeaderMap,
    Json(input): Json<Submit>,
) -> Result<impl IntoResponse> {
    let (config, wallet, _) = profile(&state, &headers).await?;
    let (sponsor, limit) = sponsor(config)?;
    let (settings, now) = tokio::try_join!(settings(config, &wallet), chain_time(&config.rpc))?;
    require_classical(&settings)?;
    let operation = Operation::from_request(input.action, config, &wallet, now, false).await?;
    let (verify, approval) = input.proof.verify(
        config.program,
        &wallet,
        operation.action(settings.nonce),
        now,
    )?;
    let mut instructions = Vec::new();
    if let Operation::Position(plan) = &operation {
        instructions.extend(
            rent_transfer(
                config,
                &wallet,
                &[(plan.accounts[1].pubkey, POSITION_BYTES)],
            )
            .await?,
        );
    }
    instructions.extend([
        verify,
        operation.instruction(config, &wallet, approval).await?,
    ]);
    let (blockhash, last_valid) = within(
        config
            .rpc
            .get_latest_blockhash_with_commitment(CommitmentConfig::finalized()),
    )
    .await?;
    let message =
        Message::new_with_blockhash(&instructions, Some(&sponsor.key.pubkey()), &blockhash);
    let transaction = checked_transaction(&config.rpc, message, &[&sponsor.key]).await?;
    let signature = broadcast(
        &state,
        config,
        &wallet,
        Some(settings.nonce),
        transaction,
        last_valid,
        limit,
    )
    .await?;
    Ok(response(json!({"signature": signature})))
}

async fn broadcast(
    state: &AuthState,
    config: &SmartWalletAuth,
    wallet: &ProfileWallet,
    nonce: Option<u64>,
    transaction: VersionedTransaction,
    last_valid: u64,
    limit: i64,
) -> Result<String> {
    let height = finalized_height(&config.rpc).await?;
    let last_valid = i64::try_from(last_valid).map_err(|_| unavailable())?;
    if height > last_valid {
        return Err(conflict("The transaction expired. Try again."));
    }
    let signature = transaction.signatures[0].to_string();
    let reserved = reserve(
        &state.pool,
        wallet,
        nonce,
        &signature,
        height,
        last_valid,
        limit,
        true,
    )
    .await?;
    if !reserved && nonce.is_some() {
        return Err(conflict("A wallet update is still pending"));
    }
    if reserved && preflight_rejected(&config.rpc, &transaction).await {
        sqlx::query("UPDATE smart_wallet_collateral_attempts SET preflight_rejected=TRUE WHERE signature=$1")
            .bind(&signature).execute(&state.pool).await?;
        return Err(AuthError(
            StatusCode::UNPROCESSABLE_ENTITY,
            "Solana rejected the mobile wallet update. Refresh and try again.",
        ));
    }
    Ok(signature)
}

pub(super) fn routes() -> Router<AuthState> {
    Router::new()
        .route("/auth/smart-wallet/trading", get(status).post(submit))
        .route("/auth/smart-wallet/trading/options", post(options))
        .merge(relay::routes())
        .layer(DefaultBodyLimit::max(12_288))
}
