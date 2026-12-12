//! A Solana wallet whose authority PDA signs only reviewed Outcomia operations.
//! A passkey controls the wallet. A short-lived key can submit scoped orders.

use anchor_lang::{
    prelude::*,
    solana_program::instruction::{get_stack_height, TRANSACTION_LEVEL_STACK_HEIGHT},
};
use anchor_spl::token::{self, Mint, Token, TokenAccount, TransferChecked};
use solana_sha256_hasher::hashv;

mod exchange;
mod falcon;
mod passkey;

pub use exchange::setup_payload;
use falcon::FALCON_KEY_SEED;
pub use falcon::{falcon_message, FalconKey, FALCON_KEY_BYTES, FALCON_SIGNATURE_BYTES};
pub use passkey::{challenge, PasskeyApproval};

declare_id!("3p1e27Xgc3WBe8kFuTmRK3LbS7KHMo7PxXrkmeWzXxLG");

const WALLET_SEED: &[u8] = b"wallet";
const AUTHORITY_SEED: &[u8] = b"authority";
const SESSION_MAX_SECONDS: i64 = 600;

pub const ENROLL: u8 = 0;
pub const AUTHORIZE_TRADES: u8 = 1;
pub const REVOKE_TRADES: u8 = 2;
pub const PREPARE_WALLET: u8 = 3;
pub const WITHDRAW: u8 = 4;
pub const ENABLE_FALCON: u8 = 5;
pub const SELECT_FALCON: u8 = 6;
pub const WITHDRAW_TOKENS: u8 = 7;
pub const FUND_AND_AUTHORIZE_TRADES: u8 = 8;

/// A salt permits more than one wallet per credential. Including the original
/// key in the seed binds enrollment to its owner, even before the account exists.
pub fn wallet_seed(salt: &[u8; 32], key: &[u8; 33]) -> [u8; 32] {
    hashv(&[b"outcomia-wallet/enrollment/v1", salt, key]).to_bytes()
}

pub fn session_payload(session: &Pubkey, expires_at: i64) -> [u8; 32] {
    hashv(&[session.as_ref(), &expires_at.to_le_bytes()]).to_bytes()
}

/// Commits to the session and each approved exchange instruction in order.
pub fn trade_funding_payload(
    session: &Pubkey,
    expires_at: i64,
    funding: impl IntoIterator<Item = [u8; 32]>,
) -> [u8; 32] {
    funding
        .into_iter()
        .fold(session_payload(session, expires_at), |payload, plan| {
            hashv(&[&payload, &plan]).to_bytes()
        })
}

fn validate_session(session: Pubkey, expires_at: i64, now: i64) -> Result<()> {
    require!(
        session != Pubkey::default()
            && expires_at > now
            && expires_at <= now.saturating_add(SESSION_MAX_SECONDS),
        WalletError::InvalidSession
    );
    Ok(())
}

/// Binds both the token account and its current owner to the approved amount.
pub fn withdrawal_payload(
    mint: &Pubkey,
    destination: &Pubkey,
    recipient: &Pubkey,
    amount: u64,
) -> [u8; 32] {
    hashv(&[
        mint.as_ref(),
        destination.as_ref(),
        recipient.as_ref(),
        &amount.to_le_bytes(),
    ])
    .to_bytes()
}

#[program]
pub mod outcomia_wallet {
    use super::*;

    /// Creates a stable wallet after a verified, domain-bound passkey assertion.
    pub fn initialize_wallet(
        ctx: Context<InitializeWallet>,
        salt: [u8; 32],
        key: [u8; 33],
        approval: PasskeyApproval,
    ) -> Result<()> {
        let seed = wallet_seed(&salt, &key);
        let wallet = &mut ctx.accounts.wallet;
        let expected = challenge(&wallet.key(), 0, approval.expires_at, ENROLL, &seed);
        approval.verify(
            &ctx.accounts.instructions,
            &key,
            &expected,
            Clock::get()?.unix_timestamp,
        )?;
        wallet.set_inner(Wallet {
            seed,
            passkey: key,
            nonce: 1,
            session: Pubkey::default(),
            session_expires_at: 0,
            bump: ctx.bumps.wallet,
            falcon_key: Pubkey::default(),
            pending_falcon_key: Pubkey::default(),
            falcon_approval: [0; 32],
        });
        Ok(())
    }

    /// Registers an immutable Falcon key separately to fit a legacy packet.
    pub fn register_falcon_key(
        ctx: Context<RegisterFalconKey>,
        digest: [u8; 32],
        wire: [u8; FALCON_KEY_BYTES],
    ) -> Result<()> {
        require!(
            solana_sha256_hasher::hash(&wire).to_bytes() == digest,
            WalletError::InvalidFalconKey
        );
        ctx.accounts.key.set_key(&wire)?;
        Ok(())
    }

    /// Pins one candidate using the passkey before anyone can stage its proof.
    /// A new selection advances the nonce and invalidates any old approval.
    pub fn select_falcon_key(
        ctx: Context<SelectFalconKey>,
        approval: PasskeyApproval,
    ) -> Result<()> {
        let wallet = &mut ctx.accounts.manage.wallet;
        require_keys_eq!(
            wallet.falcon_key,
            Pubkey::default(),
            WalletError::InvalidFalconKey
        );
        let key = ctx.accounts.key.key();
        wallet.approve(
            &ctx.accounts.manage.instructions,
            &approval,
            SELECT_FALCON,
            &key.to_bytes(),
            Clock::get()?.unix_timestamp,
        )?;
        wallet.pending_falcon_key = key;
        Ok(())
    }

    /// Records possession of the key for one exact, unexpired action. Anyone
    /// can relay the proof. It cannot authorize the action by itself.
    pub fn stage_falcon_approval(
        ctx: Context<StageFalconApproval>,
        action: u8,
        payload: [u8; 32],
        expires_at: i64,
        signature: [u8; FALCON_SIGNATURE_BYTES],
    ) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        require!(
            now < expires_at
                && expires_at <= now.saturating_add(passkey::APPROVAL_LIFETIME_SECONDS),
            WalletError::ApprovalExpired
        );
        let wallet = &mut ctx.accounts.wallet;
        let key = ctx.accounts.key.key();
        if action == ENABLE_FALCON {
            require!(
                wallet.falcon_key == Pubkey::default()
                    && wallet.pending_falcon_key == key
                    && payload == key.to_bytes(),
                WalletError::InvalidFalconKey
            );
        } else {
            require!(
                matches!(
                    action,
                    AUTHORIZE_TRADES
                        | REVOKE_TRADES
                        | PREPARE_WALLET
                        | WITHDRAW
                        | WITHDRAW_TOKENS
                        | FUND_AND_AUTHORIZE_TRADES
                ),
                WalletError::OperationUnavailable
            );
            require_keys_eq!(wallet.falcon_key, key, WalletError::InvalidFalconKey);
        }
        let digest = challenge(&wallet.key(), wallet.nonce, expires_at, action, &payload);
        let permit = falcon_message(&key, &digest);
        require!(
            ctx.accounts.key.verifies(&signature, &permit),
            WalletError::InvalidFalconProof
        );
        wallet.falcon_approval = permit;
        Ok(())
    }

    /// Permanently enables hybrid authorization for this wallet. Existing
    /// classical sessions are revoked. There is no passkey-only fallback.
    pub fn enable_falcon(
        ctx: Context<ManageWallet>,
        key: Pubkey,
        approval: PasskeyApproval,
    ) -> Result<()> {
        let wallet = &mut ctx.accounts.wallet;
        require!(
            wallet.falcon_key == Pubkey::default()
                && key != Pubkey::default()
                && wallet.pending_falcon_key == key,
            WalletError::InvalidFalconKey
        );
        wallet.approve(
            &ctx.accounts.instructions,
            &approval,
            ENABLE_FALCON,
            &key.to_bytes(),
            Clock::get()?.unix_timestamp,
        )?;
        wallet.falcon_key = key;
        wallet.pending_falcon_key = Pubkey::default();
        wallet.session = Pubkey::default();
        wallet.session_expires_at = 0;
        Ok(())
    }

    /// Replaces any previous trade session after fresh passkey approval.
    pub fn authorize_trades(
        ctx: Context<ManageWallet>,
        session: Pubkey,
        expires_at: i64,
        approval: PasskeyApproval,
    ) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        validate_session(session, expires_at, now)?;
        let wallet = &mut ctx.accounts.wallet;
        wallet.approve(
            &ctx.accounts.instructions,
            &approval,
            AUTHORIZE_TRADES,
            &session_payload(&session, expires_at),
            now,
        )?;
        wallet.session = session;
        wallet.session_expires_at = expires_at;
        Ok(())
    }

    /// Moves the exact approved collateral and grants the session atomically.
    /// Allows a deposit, optionally preceded by initial exchange balance setup.
    pub fn fund_and_authorize_trades<'info>(
        ctx: Context<'info, PrepareWallet<'info>>,
        session: Pubkey,
        expires_at: i64,
        funding: Vec<Vec<u8>>,
        approval: PasskeyApproval,
    ) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        validate_session(session, expires_at, now)?;
        exchange::verify_trade_funding(&funding, ctx.remaining_accounts.len())?;
        let groups = ctx
            .remaining_accounts
            .chunks_exact(exchange::FUNDING_ACCOUNTS);
        let payload = trade_funding_payload(
            &session,
            expires_at,
            funding.iter().zip(groups.clone()).map(|(data, accounts)| {
                setup_payload(data, accounts.iter().map(|account| account.key))
            }),
        );

        let wallet = &mut ctx.accounts.route.wallet;
        wallet.approve(
            &ctx.accounts.instructions,
            &approval,
            FUND_AND_AUTHORIZE_TRADES,
            &payload,
            now,
        )?;
        for (data, accounts) in funding.into_iter().zip(groups) {
            exchange::invoke(
                &wallet.key(),
                ctx.bumps.route.authority,
                ctx.accounts.route.authority.to_account_info(),
                ctx.accounts.route.outcomia_program.to_account_info(),
                accounts,
                data,
            )?;
        }
        wallet.session = session;
        wallet.session_expires_at = expires_at;
        Ok(())
    }

    /// Ends the current session without changing the wallet or its balances.
    pub fn revoke_trades(ctx: Context<ManageWallet>, approval: PasskeyApproval) -> Result<()> {
        let wallet = &mut ctx.accounts.wallet;
        wallet.approve(
            &ctx.accounts.instructions,
            &approval,
            REVOKE_TRADES,
            &[0; 32],
            Clock::get()?.unix_timestamp,
        )?;
        wallet.session = Pubkey::default();
        wallet.session_expires_at = 0;
        Ok(())
    }

    /// Initializes cash or positions, deposits to Outcomia's vault, or redeems
    /// resolved binary claims. The passkey approves the exact CPI.
    pub fn prepare_wallet<'info>(
        ctx: Context<'info, PrepareWallet<'info>>,
        data: Vec<u8>,
        approval: PasskeyApproval,
    ) -> Result<()> {
        exchange::verify_setup(&data, ctx.remaining_accounts.len())?;
        let payload = setup_payload(
            &data,
            ctx.remaining_accounts.iter().map(|account| account.key),
        );
        let wallet = &mut ctx.accounts.route.wallet;
        wallet.approve(
            &ctx.accounts.instructions,
            &approval,
            PREPARE_WALLET,
            &payload,
            Clock::get()?.unix_timestamp,
        )?;
        exchange::invoke(
            &wallet.key(),
            ctx.bumps.route.authority,
            ctx.accounts.route.authority.to_account_info(),
            ctx.accounts.route.outcomia_program.to_account_info(),
            ctx.remaining_accounts,
            data,
        )
    }

    /// Only the current session signer can submit the allowed order operations.
    pub fn execute_trade<'info>(
        ctx: Context<'info, ExecuteTrade<'info>>,
        data: Vec<u8>,
    ) -> Result<()> {
        require!(
            get_stack_height() == TRANSACTION_LEVEL_STACK_HEIGHT,
            WalletError::InvalidSession
        );
        let wallet = &ctx.accounts.route.wallet;
        require_keys_eq!(
            wallet.session,
            ctx.accounts.session.key(),
            WalletError::InvalidSession
        );
        require!(
            Clock::get()?.unix_timestamp < wallet.session_expires_at,
            WalletError::InvalidSession
        );
        exchange::verify_trade(&data, ctx.remaining_accounts.len())?;
        exchange::invoke(
            &wallet.key(),
            ctx.bumps.route.authority,
            ctx.accounts.route.authority.to_account_info(),
            ctx.accounts.route.outcomia_program.to_account_info(),
            ctx.remaining_accounts,
            data,
        )
    }

    /// Withdraws free exchange collateral or transfers funds that are still
    /// in the wallet's token account. The approval binds which funds to use.
    pub fn withdraw(
        ctx: Context<Withdraw>,
        amount: u64,
        from_exchange: bool,
        approval: PasskeyApproval,
    ) -> Result<()> {
        require!(amount > 0, WalletError::InvalidAmount);
        require_keys_neq!(
            ctx.accounts.wallet_token.key(),
            ctx.accounts.destination.key(),
            WalletError::InvalidDestination
        );
        let wallet = &mut ctx.accounts.route.wallet;
        let payload = withdrawal_payload(
            &ctx.accounts.mint.key(),
            &ctx.accounts.destination.key(),
            &ctx.accounts.destination.owner,
            amount,
        );
        let action = if from_exchange {
            WITHDRAW
        } else {
            WITHDRAW_TOKENS
        };
        wallet.approve(
            &ctx.accounts.instructions,
            &approval,
            action,
            &payload,
            Clock::get()?.unix_timestamp,
        )?;
        let authority = ctx.accounts.route.authority.to_account_info();
        let key = wallet.key();
        let bump = ctx.bumps.route.authority;
        if from_exchange {
            exchange::invoke(
                &key,
                bump,
                authority.clone(),
                ctx.accounts.route.outcomia_program.to_account_info(),
                &[
                    ctx.accounts.mint.to_account_info(),
                    ctx.accounts.asset_balance.to_account_info(),
                    ctx.accounts.wallet_token.to_account_info(),
                    ctx.accounts.vault_authority.to_account_info(),
                    ctx.accounts.asset_vault.to_account_info(),
                    ctx.accounts.token_program.to_account_info(),
                ],
                exchange::withdrawal_data(amount),
            )?;
        }
        let seeds: &[&[u8]] = &[AUTHORITY_SEED, key.as_ref(), &[bump]];
        token::transfer_checked(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.key(),
                TransferChecked {
                    from: ctx.accounts.wallet_token.to_account_info(),
                    mint: ctx.accounts.mint.to_account_info(),
                    to: ctx.accounts.destination.to_account_info(),
                    authority,
                },
                &[seeds],
            ),
            amount,
            ctx.accounts.mint.decimals,
        )
    }
}

/// The account stores public authorization material only. Funds and positions
/// use the separate authority PDA, whose system ownership supports rent debits.
#[account]
#[derive(InitSpace)]
pub struct Wallet {
    pub seed: [u8; 32],
    pub passkey: [u8; 33],
    pub nonce: u64,
    pub session: Pubkey,
    pub session_expires_at: i64,
    pub bump: u8,
    /// The zero address denotes P-256-only authorization.
    pub falcon_key: Pubkey,
    /// The passkey must pin this candidate before a proof can be staged.
    pub pending_falcon_key: Pubkey,
    /// Exact staged challenge, bound to the current wallet nonce.
    pub falcon_approval: [u8; 32],
}

impl Wallet {
    fn approve(
        &mut self,
        instructions: &AccountInfo<'_>,
        approval: &PasskeyApproval,
        action: u8,
        payload: &[u8; 32],
        now: i64,
    ) -> Result<()> {
        // The caller derives the account from the stored enrollment seed.
        let address = Pubkey::create_program_address(&[WALLET_SEED, &self.seed, &[self.bump]], &ID)
            .map_err(|_| error!(WalletError::InvalidAssertion))?;
        let expected = challenge(&address, self.nonce, approval.expires_at, action, payload);
        approval.verify(instructions, &self.passkey, &expected, now)?;
        let falcon_key = if action == ENABLE_FALCON {
            Pubkey::new_from_array(*payload)
        } else {
            self.falcon_key
        };
        if falcon_key != Pubkey::default() {
            require!(
                self.falcon_approval == falcon_message(&falcon_key, &expected),
                WalletError::MissingFalconApproval
            );
        }
        self.falcon_approval = [0; 32];
        self.nonce = self
            .nonce
            .checked_add(1)
            .ok_or_else(|| error!(WalletError::NonceExhausted))?;
        Ok(())
    }
}

#[derive(Accounts)]
#[instruction(salt: [u8; 32], key: [u8; 33])]
pub struct InitializeWallet<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(init, payer = payer, space = 8 + Wallet::INIT_SPACE, seeds = [WALLET_SEED, &wallet_seed(&salt, &key)], bump)]
    pub wallet: Account<'info, Wallet>,
    /// CHECK: The address is constrained to the runtime instructions sysvar.
    #[account(address = solana_instructions_sysvar::ID)]
    pub instructions: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(digest: [u8; 32])]
pub struct RegisterFalconKey<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(init, payer = payer, space = 8 + FalconKey::INIT_SPACE,
        seeds = [FALCON_KEY_SEED, &digest], bump)]
    pub key: Box<Account<'info, FalconKey>>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct SelectFalconKey<'info> {
    pub manage: ManageWallet<'info>,
    pub key: Box<Account<'info, FalconKey>>,
}

#[derive(Accounts)]
pub struct StageFalconApproval<'info> {
    #[account(mut, seeds = [WALLET_SEED, &wallet.seed], bump = wallet.bump)]
    pub wallet: Account<'info, Wallet>,
    // Only RegisterFalconKey can create this typed account, and its key bytes
    // can never change after creation.
    pub key: Box<Account<'info, FalconKey>>,
}

#[derive(Accounts)]
pub struct ManageWallet<'info> {
    #[account(mut, seeds = [WALLET_SEED, &wallet.seed], bump = wallet.bump)]
    pub wallet: Account<'info, Wallet>,
    /// CHECK: The address is constrained to the runtime instructions sysvar.
    #[account(address = solana_instructions_sysvar::ID)]
    pub instructions: UncheckedAccount<'info>,
}

#[derive(Accounts)]
pub struct WalletRoute<'info> {
    #[account(mut, seeds = [WALLET_SEED, &wallet.seed], bump = wallet.bump)]
    pub wallet: Account<'info, Wallet>,
    #[account(mut, seeds = [AUTHORITY_SEED, wallet.key().as_ref()], bump)]
    pub authority: SystemAccount<'info>,
    /// CHECK: Only the executable Outcomia program can receive this PDA signer.
    #[account(address = exchange::OUTCOMIA_ID, executable)]
    pub outcomia_program: UncheckedAccount<'info>,
}

#[derive(Accounts)]
pub struct PrepareWallet<'info> {
    pub route: WalletRoute<'info>,
    /// CHECK: The address is constrained to the runtime instructions sysvar.
    #[account(address = solana_instructions_sysvar::ID)]
    pub instructions: UncheckedAccount<'info>,
}

#[derive(Accounts)]
pub struct ExecuteTrade<'info> {
    pub route: WalletRoute<'info>,
    pub session: Signer<'info>,
}

#[derive(Accounts)]
pub struct Withdraw<'info> {
    pub route: WalletRoute<'info>,
    /// CHECK: The Outcomia CPI verifies its canonical account and owner.
    #[account(mut)]
    pub asset_balance: UncheckedAccount<'info>,
    pub mint: Account<'info, Mint>,
    #[account(mut, token::mint = mint, token::authority = route.authority)]
    pub wallet_token: Account<'info, TokenAccount>,
    #[account(mut, token::mint = mint)]
    pub destination: Account<'info, TokenAccount>,
    /// CHECK: The Outcomia CPI verifies its canonical vault authority PDA.
    pub vault_authority: UncheckedAccount<'info>,
    /// CHECK: The Outcomia CPI verifies its canonical vault, owner and mint.
    #[account(mut)]
    pub asset_vault: UncheckedAccount<'info>,
    /// CHECK: The address is constrained to the runtime instructions sysvar.
    #[account(address = solana_instructions_sysvar::ID)]
    pub instructions: UncheckedAccount<'info>,
    pub token_program: Program<'info, Token>,
}

#[error_code]
pub enum WalletError {
    #[msg("The passkey assertion does not authorize this action")]
    InvalidAssertion,
    #[msg("The P-256 verification instruction does not match this assertion")]
    MissingPrecompile,
    #[msg("The passkey approval is expired or too far in the future")]
    ApprovalExpired,
    #[msg("The wallet has no usable trading session for this signer")]
    InvalidSession,
    #[msg("That instruction is outside the wallet operation scope")]
    OperationUnavailable,
    #[msg("The withdrawal amount must be positive")]
    InvalidAmount,
    #[msg("The withdrawal must use a separate destination account")]
    InvalidDestination,
    #[msg("The wallet nonce cannot be advanced")]
    NonceExhausted,
    #[msg("That Falcon key cannot be used for this wallet action")]
    InvalidFalconKey,
    #[msg("The Falcon signature does not authorize this action")]
    InvalidFalconProof,
    #[msg("A matching Falcon approval is required")]
    MissingFalconApproval,
}
