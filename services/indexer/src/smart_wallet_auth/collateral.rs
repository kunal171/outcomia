//! Sponsors the wallet program's approved Devnet USDC operations.
mod redemption;
mod withdrawal;
use super::{
    enroll::{
        chain_time, checked_transaction, finalized_height, preflight_rejected, profile, within,
        MAX_RENT_LAMPORTS,
    },
    proof::{
        Proof, VerifiedApproval, WalletAction, APPROVAL_SECONDS, INSTRUCTIONS_SYSVAR,
        SYSTEM_PROGRAM,
    },
    ProfileWallet, SmartWalletAuth,
};
use crate::auth::{AuthError, AuthState, Result};
use axum::{
    extract::{DefaultBodyLimit, Query, State},
    http::{header, HeaderMap, StatusCode},
    response::IntoResponse,
    routing::{get, post},
    Json, Router,
};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use borsh::{BorshDeserialize, BorshSerialize};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use solana_commitment_config::CommitmentConfig;
use solana_instruction::{AccountMeta, Instruction};
use solana_message::Message;
use solana_pubkey::Pubkey;
use solana_signer::Signer;
use sqlx::PgPool;

pub(super) const MINT: Pubkey =
    Pubkey::from_str_const("FUU2RPtv519UtUD2apwBRUM8BT2x2Kew71AxRRLMCAbd");
pub(super) const DEVNET_USDC: Pubkey =
    Pubkey::from_str_const("4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU");

/// Missing mint means the original Outcomia test asset. Never default an
/// explicitly supplied, unsupported mint.
#[derive(Clone, Copy, Deserialize)]
#[serde(try_from = "String")]
pub(super) struct CollateralMint(Pubkey);

impl Default for CollateralMint {
    fn default() -> Self {
        Self(MINT)
    }
}

impl CollateralMint {
    pub(super) fn checked(key: Pubkey) -> Option<Self> {
        [MINT, DEVNET_USDC].contains(&key).then_some(Self(key))
    }

    pub(super) fn key(self) -> Pubkey {
        self.0
    }
}

impl TryFrom<String> for CollateralMint {
    type Error = &'static str;
    fn try_from(value: String) -> std::result::Result<Self, Self::Error> {
        value
            .parse()
            .ok()
            .and_then(Self::checked)
            .ok_or("Unsupported collateral mint")
    }
}

#[derive(Deserialize)]
struct BalanceQuery {
    #[serde(default)]
    mint: CollateralMint,
}

const TOKEN: Pubkey = Pubkey::from_str_const("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const ASSOCIATED_TOKEN: Pubkey =
    Pubkey::from_str_const("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
const ASSET_BALANCE_BYTES: usize = 89;
const TOKEN_ACCOUNT_BYTES: usize = 165;
pub(super) const PREPARE_WALLET: u8 = 3;

#[derive(BorshDeserialize)]
struct AssetBalance {
    owner: Pubkey,
    mint: Pubkey,
    free: u64,
    locked: u64,
    bump: u8,
}

struct Accounts {
    mint: Pubkey,
    ledger: Pubkey,
    ledger_bump: u8,
    source: Pubkey,
    vault_owner: Pubkey,
    vault: Pubkey,
}

impl Accounts {
    fn derive(exchange: &Pubkey, authority: &Pubkey, asset: CollateralMint) -> Self {
        let mint = asset.key();
        let derive = |seed| Pubkey::find_program_address(&[seed, mint.as_ref()], exchange).0;
        let (ledger, ledger_bump) = Pubkey::find_program_address(
            &[b"asset_balance", authority.as_ref(), mint.as_ref()],
            exchange,
        );
        Self {
            mint,
            ledger,
            ledger_bump,
            vault_owner: derive(b"asset_authority"),
            vault: derive(b"asset_vault"),
            source: associated_token_address(authority, mint),
        }
    }

    /// Keep the exact exchange account order used by the wallet CPI.
    fn plan(&self, amount: Option<u64>) -> Plan {
        let mut accounts = vec![
            AccountMeta::new_readonly(self.mint, false),
            AccountMeta::new(self.ledger, false),
        ];
        let mut bytes = match amount {
            Some(_) => discriminator("global:deposit_asset").to_vec(),
            None => discriminator("global:initialize_asset_balance").to_vec(),
        };
        if let Some(amount) = amount {
            accounts.push(AccountMeta::new(self.source, false));
            bytes.extend_from_slice(&amount.to_le_bytes());
        }
        accounts.extend([
            AccountMeta::new_readonly(self.vault_owner, false),
            AccountMeta::new(self.vault, false),
            AccountMeta::new_readonly(TOKEN, false),
        ]);
        if amount.is_none() {
            accounts.push(AccountMeta::new_readonly(SYSTEM_PROGRAM, false));
        }
        Plan { bytes, accounts }
    }
}

fn associated_token_address(owner: &Pubkey, mint: Pubkey) -> Pubkey {
    Pubkey::find_program_address(
        &[owner.as_ref(), TOKEN.as_ref(), mint.as_ref()],
        &ASSOCIATED_TOKEN,
    )
    .0
}

pub(super) struct Plan {
    pub(super) bytes: Vec<u8>,
    pub(super) accounts: Vec<AccountMeta>,
}

impl Plan {
    pub(super) fn action(&self, nonce: u64) -> WalletAction {
        let mut payload: [u8; 32] = Sha256::digest(&self.bytes).into();
        for account in &self.accounts {
            let mut digest = Sha256::new();
            digest.update(payload);
            digest.update(account.pubkey.as_ref());
            payload = digest.finalize().into();
        }
        WalletAction {
            nonce,
            kind: PREPARE_WALLET,
            payload,
        }
    }

    pub(super) fn instruction(
        self,
        config: &SmartWalletAuth,
        wallet: &ProfileWallet,
        approval: VerifiedApproval,
    ) -> Result<Instruction> {
        #[derive(BorshSerialize)]
        struct Prepare {
            bytes: Vec<u8>,
            approval: VerifiedApproval,
        }
        let mut data = discriminator("global:prepare_wallet").to_vec();
        Prepare {
            bytes: self.bytes,
            approval,
        }
        .serialize(&mut data)
        .map_err(|_| unavailable())?;
        let mut accounts = vec![
            AccountMeta::new(wallet.config, false),
            AccountMeta::new(wallet.authority, false),
            AccountMeta::new_readonly(config.exchange, false),
            AccountMeta::new_readonly(INSTRUCTIONS_SYSVAR, false),
        ];
        accounts.extend(self.accounts);
        Ok(Instruction {
            program_id: config.program,
            accounts,
            data,
        })
    }
}

struct Snapshot {
    nonce: u64,
    hybrid: bool,
    ledger: Option<AssetBalance>,
    ledger_prefund: u64,
    vault_prefund: Option<u64>,
    tokens: u64,
    token_state: Option<u8>,
    authority_lamports: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Collateral {
    mint: String,
    initialized: bool,
    nonce: String,
    free_atoms: String,
    locked_atoms: String,
    wallet_atoms: String,
    hybrid: bool,
    sponsor_enabled: bool,
    pending: bool,
}

pub(super) fn discriminator(name: &str) -> [u8; 8] {
    Sha256::digest(name.as_bytes())[..8].try_into().unwrap()
}

fn unavailable() -> AuthError {
    AuthError(
        StatusCode::SERVICE_UNAVAILABLE,
        "Trading balance is unavailable",
    )
}

fn conflict(message: &'static str) -> AuthError {
    AuthError(StatusCode::CONFLICT, message)
}

async fn snapshot(
    config: &SmartWalletAuth,
    wallet: &ProfileWallet,
    addresses: &Accounts,
) -> Result<Snapshot> {
    let values = within(config.rpc.get_multiple_accounts_with_commitment(
        &[
            wallet.config,
            addresses.ledger,
            addresses.source,
            addresses.vault,
            wallet.authority,
        ],
        CommitmentConfig::finalized(),
    ))
    .await?
    .value;
    let [settings, ledger, source, vault, authority] = values.as_slice() else {
        return Err(unavailable());
    };
    let settings = settings
        .as_ref()
        .filter(|row| row.owner == config.program && !row.executable)
        .ok_or(conflict("Create your mobile wallet first"))?;
    let settings = wallet.check_config(&settings.data).map_err(conflict)?;

    let ledger_prefund = ledger
        .as_ref()
        .filter(|row| row.owner == SYSTEM_PROGRAM && row.data.is_empty())
        .map_or(0, |row| row.lamports);
    // A system transfer can prefund a PDA before Anchor allocates its data.
    let vault_prefund = match vault.as_ref() {
        None => Some(0),
        Some(row) if row.owner == SYSTEM_PROGRAM && row.data.is_empty() => Some(row.lamports),
        Some(row) if row.owner == TOKEN && !row.executable => None,
        _ => return Err(conflict("Unexpected exchange vault account")),
    };
    let ledger = ledger
        .as_ref()
        .filter(|row| row.owner != SYSTEM_PROGRAM || !row.data.is_empty())
        .map(|row| {
            if row.owner != config.exchange || row.executable {
                return Err(conflict("Unexpected trading balance account"));
            }
            let data = row
                .data
                .strip_prefix(discriminator("account:AssetBalance").as_slice())
                .ok_or(conflict("Unexpected trading balance account"))?;
            let balance = AssetBalance::try_from_slice(data)
                .map_err(|_| conflict("Invalid trading balance"))?;
            if balance.owner != wallet.authority
                || balance.mint != addresses.mint
                || balance.bump != addresses.ledger_bump
            {
                return Err(conflict(
                    "The trading balance does not belong to your mobile wallet",
                ));
            }
            Ok(balance)
        })
        .transpose()?;
    let source = source
        .as_ref()
        .filter(|row| row.owner != SYSTEM_PROGRAM || !row.data.is_empty())
        .map(|row| {
            // SPL Account layout: 32-byte mint, 32-byte owner, u64 amount.
            // Frozen or uninitialized accounts cannot fund the exchange.
            if row.owner != TOKEN
                || row.executable
                || row.data.len() != TOKEN_ACCOUNT_BYTES
                || row.data[..32] != addresses.mint.to_bytes()
                || row.data[32..64] != wallet.authority.to_bytes()
            {
                return Err(conflict("Unexpected mobile wallet token account"));
            }
            Ok((
                row.data[108],
                u64::from_le_bytes(row.data[64..72].try_into().unwrap()),
            ))
        })
        .transpose()?;
    let tokens = source
        .filter(|(state, _)| *state == 1)
        .map_or(0, |(_, amount)| amount);
    Ok(Snapshot {
        nonce: settings.nonce,
        hybrid: settings.falcon_key != Pubkey::default(),
        ledger,
        ledger_prefund,
        vault_prefund,
        tokens,
        token_state: source.map(|(state, _)| state),
        authority_lamports: authority.as_ref().map_or(0, |row| row.lamports),
    })
}

pub(super) fn available(config: &SmartWalletAuth) -> Option<i64> {
    config
        .sponsor
        .as_ref()
        .and_then(|sponsor| sponsor.collateral_daily_limit)
}

pub(super) async fn pending(
    pool: &PgPool,
    config: &SmartWalletAuth,
    wallet: &ProfileWallet,
    nonce: u64,
) -> Result<bool> {
    let end: Option<i64> = sqlx::query_scalar(
        "SELECT MAX(last_valid_height) FROM smart_wallet_collateral_attempts WHERE wallet=$1 AND wallet_nonce=$2 AND NOT preflight_rejected",
    ).bind(wallet.config.to_string()).bind(nonce.to_string()).fetch_one(pool).await?;
    match end {
        Some(end) => Ok(finalized_height(&config.rpc).await? <= end),
        None => Ok(false),
    }
}

async fn status(
    State(state): State<AuthState>,
    headers: HeaderMap,
    Query(query): Query<BalanceQuery>,
) -> Result<impl IntoResponse> {
    let (config, wallet, _) = profile(&state, &headers).await?;
    let accounts = Accounts::derive(&config.exchange, &wallet.authority, query.mint);
    let result = snapshot(config, &wallet, &accounts).await?;
    let in_flight = pending(&state.pool, config, &wallet, result.nonce).await?;
    Ok((
        [(header::CACHE_CONTROL, "no-store")],
        Json(Collateral {
            mint: accounts.mint.to_string(),
            initialized: result.ledger.is_some(),
            nonce: result.nonce.to_string(),
            free_atoms: result
                .ledger
                .as_ref()
                .map_or(0, |balance| balance.free)
                .to_string(),
            locked_atoms: result
                .ledger
                .as_ref()
                .map_or(0, |balance| balance.locked)
                .to_string(),
            wallet_atoms: result.tokens.to_string(),
            hybrid: result.hybrid,
            sponsor_enabled: available(config).is_some(),
            pending: in_flight,
        }),
    ))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct MoveFunds {
    #[serde(default)]
    mint: CollateralMint,
    amount_atoms: Option<String>,
}

impl MoveFunds {
    fn validate(&self, result: &Snapshot) -> Result<Option<u64>> {
        if result.hybrid {
            return Err(conflict(
                "This wallet requires Falcon-512 approval as well as a passkey",
            ));
        }
        match (&self.amount_atoms, result.ledger.is_some()) {
            (None, false) => Ok(None),
            (None, true) => Err(conflict("Your trading balance is already set up")),
            (Some(_), false) => Err(conflict("Set up your trading balance first")),
            (Some(value), true) => {
                let amount: u64 = value.parse().map_err(|_| invalid_amount())?;
                if amount == 0 || amount > result.tokens {
                    return Err(invalid_amount());
                }
                Ok(Some(amount))
            }
        }
    }
}

fn invalid_amount() -> AuthError {
    AuthError(
        StatusCode::BAD_REQUEST,
        "Enter an amount within your available wallet balance",
    )
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ApprovalOptions {
    program: String,
    wallet: String,
    credential_id: String,
    compressed_key: String,
    payload: String,
    nonce: String,
    expires_at: i64,
}

async fn options(
    State(state): State<AuthState>,
    headers: HeaderMap,
    Json(request): Json<MoveFunds>,
) -> Result<impl IntoResponse> {
    let (config, wallet, credential_id) = profile(&state, &headers).await?;
    available(config).ok_or_else(unavailable)?;
    let accounts = Accounts::derive(&config.exchange, &wallet.authority, request.mint);
    let (result, now) = tokio::try_join!(
        snapshot(config, &wallet, &accounts),
        chain_time(&config.rpc)
    )?;
    let amount = request.validate(&result)?;
    if pending(&state.pool, config, &wallet, result.nonce).await? {
        return Err(conflict("Your previous collateral update is still pending"));
    }
    let action = accounts.plan(amount).action(result.nonce);
    Ok((
        [(header::CACHE_CONTROL, "no-store")],
        Json(ApprovalOptions {
            program: config.program.to_string(),
            wallet: wallet.config.to_string(),
            credential_id,
            compressed_key: URL_SAFE_NO_PAD.encode(wallet.passkey),
            payload: URL_SAFE_NO_PAD.encode(action.payload),
            nonce: result.nonce.to_string(),
            expires_at: now + APPROVAL_SECONDS,
        }),
    ))
}

#[derive(Deserialize)]
struct Submit {
    #[serde(flatten)]
    request: MoveFunds,
    proof: Proof,
}

async fn submit(
    State(state): State<AuthState>,
    headers: HeaderMap,
    Json(input): Json<Submit>,
) -> Result<impl IntoResponse> {
    let (config, wallet, _) = profile(&state, &headers).await?;
    let limit = available(config).ok_or_else(unavailable)?;
    let sponsor = config.sponsor.as_ref().ok_or_else(unavailable)?;
    let addresses = Accounts::derive(&config.exchange, &wallet.authority, input.request.mint);
    let (result, now) = tokio::try_join!(
        snapshot(config, &wallet, &addresses),
        chain_time(&config.rpc)
    )?;
    let amount = input.request.validate(&result)?;
    let plan = addresses.plan(amount);
    let (verification, approval) =
        input
            .proof
            .verify(config.program, &wallet, plan.action(result.nonce), now)?;

    let mut instructions = Vec::new();
    if amount.is_none() {
        let needed = setup_rent(config, &result).await?;
        if needed > 0 {
            instructions.push(solana_system_interface::instruction::transfer(
                &sponsor.key.pubkey(),
                &wallet.authority,
                needed,
            ));
        }
    }
    instructions.push(verification);
    instructions.push(plan.instruction(config, &wallet, approval)?);
    submit_sponsored(&state, config, &wallet, result.nonce, instructions, limit).await?;
    Ok((
        [(header::CACHE_CONTROL, "no-store")],
        Json(serde_json::json!({ "pending": true })),
    ))
}

/// Additional lamports for the canonical cash ledger and vault.
async fn setup_rent(config: &SmartWalletAuth, result: &Snapshot) -> Result<u64> {
    let asset_rent = within(
        config
            .rpc
            .get_minimum_balance_for_rent_exemption(ASSET_BALANCE_BYTES),
    )
    .await?;
    let vault_rent = match result.vault_prefund {
        Some(prefund) => within(
            config
                .rpc
                .get_minimum_balance_for_rent_exemption(TOKEN_ACCOUNT_BYTES),
        )
        .await?
        .saturating_sub(prefund),
        None => 0,
    };
    let rent = asset_rent
        .saturating_sub(result.ledger_prefund)
        .checked_add(vault_rent)
        .ok_or_else(unavailable)?;
    if rent > MAX_RENT_LAMPORTS {
        return Err(unavailable());
    }
    Ok(rent.saturating_sub(result.authority_lamports))
}

/// Build the only funding instructions accepted by the combined approval.
pub(super) async fn trade_funding(
    config: &SmartWalletAuth,
    wallet: &ProfileWallet,
    amount: u64,
    calculate_rent: bool,
) -> Result<(Vec<Plan>, u64)> {
    available(config).ok_or_else(unavailable)?;
    let accounts = Accounts::derive(
        &config.exchange,
        &wallet.authority,
        CollateralMint::default(),
    );
    let result = snapshot(config, wallet, &accounts).await?;
    if amount == 0 || amount > result.tokens {
        return Err(invalid_amount());
    }
    let mut plans = Vec::with_capacity(2);
    let rent = if result.ledger.is_none() {
        plans.push(accounts.plan(None));
        if calculate_rent {
            setup_rent(config, &result).await?
        } else {
            0
        }
    } else {
        0
    };
    plans.push(accounts.plan(Some(amount)));
    Ok((plans, rent))
}

/// Reserve the nonce before broadcasting. An ambiguous RPC response keeps the
/// reservation until finality or blockhash expiry.
async fn submit_sponsored(
    state: &AuthState,
    config: &SmartWalletAuth,
    wallet: &ProfileWallet,
    nonce: u64,
    instructions: Vec<Instruction>,
    limit: i64,
) -> Result<Option<String>> {
    let sponsor = config.sponsor.as_ref().ok_or_else(unavailable)?;
    let (height, (blockhash, last_valid)) = tokio::try_join!(
        finalized_height(&config.rpc),
        within(
            config
                .rpc
                .get_latest_blockhash_with_commitment(CommitmentConfig::finalized())
        ),
    )?;
    let message =
        Message::new_with_blockhash(&instructions, Some(&sponsor.key.pubkey()), &blockhash);
    let transaction = checked_transaction(&config.rpc, message, &[&sponsor.key]).await?;
    let signature = transaction.signatures[0].to_string();
    if !reserve(
        &state.pool,
        wallet,
        Some(nonce),
        &signature,
        height,
        last_valid.try_into().map_err(|_| unavailable())?,
        SponsorBudget::Collateral(limit),
    )
    .await?
    {
        return Ok(None);
    }
    if preflight_rejected(&config.rpc, &transaction).await {
        sqlx::query("UPDATE smart_wallet_collateral_attempts SET preflight_rejected=TRUE WHERE signature=$1")
            .bind(&signature).execute(&state.pool).await?;
        return Err(AuthError(
            StatusCode::UNPROCESSABLE_ENTITY,
            "Solana rejected the collateral update. Refresh and try again.",
        ));
    }
    Ok(Some(signature))
}

/// A funded session consumes both quotas while reserving one nonce and signature.
pub(super) enum SponsorBudget {
    Collateral(i64),
    Trading(i64),
    FundedTrade { collateral: i64, trading: i64 },
}

/// Serializes sponsor spend and permits one outstanding approval per wallet nonce.
pub(super) async fn reserve(
    pool: &PgPool,
    wallet: &ProfileWallet,
    nonce: Option<u64>,
    signature: &str,
    height: i64,
    last_valid: i64,
    budget: SponsorBudget,
) -> Result<bool> {
    let mut tx = pool.begin().await?;
    sqlx::query("SELECT pg_advisory_xact_lock(583494602)")
        .execute(&mut *tx)
        .await?;
    let key = wallet.config.to_string();
    let nonce = nonce.map(|nonce| nonce.to_string()).unwrap_or_default();
    let active: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM smart_wallet_collateral_attempts WHERE signature=$4 OR ($2<>'' AND wallet=$1 AND wallet_nonce=$2 AND last_valid_height >= $3 AND NOT preflight_rejected))",
    ).bind(&key).bind(&nonce).bind(height).bind(signature).fetch_one(&mut *tx).await?;
    if active {
        return Ok(false);
    }
    let (collateral_limit, trading_limit) = match budget {
        SponsorBudget::Collateral(limit) => (Some(limit), None),
        SponsorBudget::Trading(limit) => (None, Some(limit)),
        SponsorBudget::FundedTrade {
            collateral,
            trading,
        } => (Some(collateral), Some(trading)),
    };
    let (collateral_used, trading_used): (i64, i64) = sqlx::query_as(
        "SELECT COUNT(*) FILTER (WHERE NOT trading OR funded_trade),
                COUNT(*) FILTER (WHERE trading)
         FROM smart_wallet_collateral_attempts WHERE created_at > NOW() - INTERVAL '24 hours'",
    )
    .fetch_one(&mut *tx)
    .await?;
    if collateral_limit.is_some_and(|limit| collateral_used >= limit)
        || trading_limit.is_some_and(|limit| trading_used >= limit)
    {
        return Err(AuthError(
            StatusCode::TOO_MANY_REQUESTS,
            "Wallet sponsorship budget reached. Try again later.",
        ));
    }
    sqlx::query("DELETE FROM smart_wallet_collateral_attempts WHERE created_at < NOW() - INTERVAL '2 days' AND last_valid_height < $1")
        .bind(height).execute(&mut *tx).await?;
    sqlx::query("INSERT INTO smart_wallet_collateral_attempts (wallet,wallet_nonce,signature,last_valid_height,trading,funded_trade) VALUES($1,$2,$3,$4,$5,$6)")
        .bind(key).bind(nonce).bind(signature).bind(last_valid)
        .bind(trading_limit.is_some()).bind(matches!(budget, SponsorBudget::FundedTrade { .. })).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(true)
}

pub(super) fn routes() -> Router<AuthState> {
    Router::new()
        .route("/auth/smart-wallet/collateral", get(status).post(submit))
        .route("/auth/smart-wallet/collateral/options", post(options))
        .merge(redemption::routes())
        .merge(withdrawal::routes())
        .layer(DefaultBodyLimit::max(2_048))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn balances_and_plans_are_isolated_by_approved_mint() {
        let exchange = Pubkey::new_unique();
        let owner = Pubkey::new_unique();
        let read = |body: &str| {
            serde_json::from_str::<MoveFunds>(body)
                .map(|v| Accounts::derive(&exchange, &owner, v.mint))
        };
        let old = read("{}").unwrap();
        assert_eq!(old.mint, MINT);
        let dev = read(&format!(r#"{{"mint":"{DEVNET_USDC}"}}"#)).unwrap();
        assert_eq!(dev.mint, DEVNET_USDC);
        assert_ne!(old.source, dev.source);
        assert_ne!(old.ledger, dev.ledger);
        assert_ne!(old.vault_owner, dev.vault_owner);
        assert_ne!(old.vault, dev.vault);
        for amount in [None, Some(100)] {
            assert_eq!(dev.plan(amount).accounts[0].pubkey, DEVNET_USDC);
            assert_ne!(
                old.plan(amount).action(1).payload,
                dev.plan(amount).action(1).payload
            );
        }
        for bad in [
            r#"{"mint":null}"#,
            r#"{"mint":""}"#,
            r#"{"mint":"11111111111111111111111111111111"}"#,
        ] {
            assert!(read(bad).is_err());
        }
    }

    #[test]
    fn setup_and_deposit_bind_distinct_canonical_accounts_and_amounts() {
        let authority = Pubkey::new_unique();
        let addresses =
            Accounts::derive(&Pubkey::new_unique(), &authority, CollateralMint::default());
        let setup = addresses.plan(None);
        let deposit = addresses.plan(Some(1_250_000));
        assert_eq!(
            setup.bytes,
            discriminator("global:initialize_asset_balance")
        );
        assert_eq!(&deposit.bytes[..8], &discriminator("global:deposit_asset"));
        assert_eq!(&deposit.bytes[8..], &1_250_000u64.to_le_bytes());
        assert_eq!(deposit.accounts[2].pubkey, addresses.source);
        assert!(!deposit.accounts.iter().any(|account| account.is_signer));
        assert_ne!(setup.action(1).payload, deposit.action(1).payload);
        assert_ne!(
            addresses.plan(Some(1)).action(1).payload,
            deposit.action(1).payload
        );
    }

    #[sqlx::test(migrations = "./migrations")]
    #[ignore = "requires isolated PostgreSQL"]
    async fn collateral_reservations_hold_one_attempt_per_nonce(pool: PgPool) {
        let wallet = ProfileWallet::derive(&Pubkey::new_unique(), b"test", [2; 33]);
        let (left, right) = tokio::join!(
            reserve(
                &pool,
                &wallet,
                Some(1),
                "left",
                10,
                30,
                SponsorBudget::Collateral(2)
            ),
            reserve(
                &pool,
                &wallet,
                Some(1),
                "right",
                10,
                30,
                SponsorBudget::Collateral(2)
            ),
        );
        assert_ne!(left.unwrap(), right.unwrap());

        // Trading and collateral approvals spend different budgets but
        // consume the same on-chain wallet nonce.
        assert!(!reserve(
            &pool,
            &wallet,
            Some(1),
            "session",
            10,
            30,
            SponsorBudget::Trading(1)
        )
        .await
        .unwrap());
        assert!(reserve(
            &pool,
            &wallet,
            None,
            "relayed",
            10,
            30,
            SponsorBudget::Trading(1)
        )
        .await
        .unwrap());
        assert!(!reserve(
            &pool,
            &wallet,
            None,
            "relayed",
            11,
            30,
            SponsorBudget::Trading(1)
        )
        .await
        .unwrap());

        // Finalized setup changes the nonce. A deposit can proceed even
        // while setup's blockhash is still valid.
        assert!(reserve(
            &pool,
            &wallet,
            Some(2),
            "deposit",
            11,
            31,
            SponsorBudget::Collateral(2)
        )
        .await
        .unwrap());
        let quota = reserve(
            &pool,
            &wallet,
            Some(3),
            "over-limit",
            12,
            32,
            SponsorBudget::Collateral(2),
        )
        .await
        .unwrap_err();
        assert_eq!(quota.0, StatusCode::TOO_MANY_REQUESTS);
    }

    #[sqlx::test(migrations = "./migrations")]
    #[ignore = "requires isolated PostgreSQL"]
    async fn combined_trade_reserves_both_sponsor_budgets(pool: PgPool) {
        let wallet = ProfileWallet::derive(&Pubkey::new_unique(), b"test", [2; 33]);
        let budget = SponsorBudget::FundedTrade {
            collateral: 1,
            trading: 1,
        };
        assert!(reserve(&pool, &wallet, Some(1), "funded", 10, 30, budget)
            .await
            .unwrap());
        let (collateral, trading) = tokio::join!(
            reserve(
                &pool,
                &wallet,
                Some(2),
                "deposit",
                10,
                30,
                SponsorBudget::Collateral(1)
            ),
            reserve(
                &pool,
                &wallet,
                None,
                "order",
                10,
                30,
                SponsorBudget::Trading(1)
            ),
        );
        assert_eq!(collateral.unwrap_err().0, StatusCode::TOO_MANY_REQUESTS);
        assert_eq!(trading.unwrap_err().0, StatusCode::TOO_MANY_REQUESTS);
        assert!(!reserve(
            &pool,
            &wallet,
            Some(1),
            "retry",
            10,
            30,
            SponsorBudget::Trading(5)
        )
        .await
        .unwrap());
    }
}
