//! Outcome disputes on prediction markets (club rules milestone 3).
//!
//! Every proposal creates (or reuses) the market's dispute record, which fixes
//! the dispute window: the club window for club markets, the regular one for
//! all others. Finalization waits for both the review delay and that window.
//!
//! During the window any holder of the market's contracts may open one
//! dispute, posting a bond of whole collateral tokens. Trading has already
//! closed by then, so a dispute only holds finalization (and with it
//! redemption) and the resolver's corrections. An eligible protocol admin
//! rules before the deadline. After it the super-admin may rule too, for one
//! extension of the same length. Then anyone can expire the dispute: the market
//! becomes invalid and the bond is lost. Every ruling is final.

use anchor_lang::prelude::*;
use anchor_spl::token::{
    close_account, transfer, CloseAccount, Mint, Token, TokenAccount, Transfer,
};

use crate::{
    constants::*,
    errors::{admin, club, dispute, multi_outcome as multi_errors},
    resolution::{self, DisputeGate, ResolutionMarket},
    state::*,
};

// ----- Settings -----

#[derive(Accounts)]
pub struct SetMarketDisputeWindow<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(seeds = [ADMIN_SEED, admin.key().as_ref()], bump = admin_record.bump,
        constraint = admin_record.authority == admin.key() @ admin::UnauthorizedAdmin,
        constraint = admin_record.status == AdminStatus::Active @ admin::AdminDisabled)]
    pub admin_record: Account<'info, AdminRecord>,
    /// A public binary market; club markets live under another seed and keep
    /// the club window.
    #[account(seeds = [PREDICTION_MARKET_SEED, market.market_id.as_ref()], bump = market.bump)]
    pub market: Box<Account<'info, PredictionMarket>>,
    #[account(seeds = [DISPUTE_CONFIG_SEED], bump = dispute_config.bump)]
    pub dispute_config: Box<Account<'info, DisputeConfig>>,
    /// Created here, before any proposal, so the first proposal keeps this
    /// window instead of taking the regular one.
    #[account(init, payer = admin, space = 8 + MarketDispute::INIT_SPACE,
        seeds = [MARKET_DISPUTE_SEED, market.key().as_ref()], bump)]
    pub dispute: Box<Account<'info, MarketDispute>>,
    pub system_program: Program<'info, System>,
}

/// Gives one public binary market a shorter dispute window, for markets whose
/// outcome anyone can check quickly (a price at a set time). Disputes work as
/// usual, only sooner. It can be set once, before the first proposal.
///
/// # Errors
/// Not an active admin; a market that has a proposal or a result; a window
/// under 15 minutes or over the regular window; or a dispute record that
/// already exists.
pub fn handle_set_market_dispute_window(
    ctx: Context<SetMarketDisputeWindow>,
    window_seconds: u64,
) -> Result<()> {
    let market = &ctx.accounts.market;
    require!(
        market.proposal().is_none()
            && market.final_outcome().is_none()
            && (MIN_MARKET_DISPUTE_WINDOW_SECONDS
                ..=ctx.accounts.dispute_config.regular_window_seconds)
                .contains(&window_seconds),
        dispute::InvalidMarketDisputeWindow
    );
    let record = &mut ctx.accounts.dispute;
    record.market = market.key();
    record.window_seconds = window_seconds;
    record.club_market = false;
    record.state = DisputeState::None;
    record.bump = ctx.bumps.dispute;
    emit!(crate::events::MarketDisputeWindowSetEvent {
        market: market.key(),
        window_seconds,
        admin: ctx.accounts.admin.key(),
    });
    Ok(())
}

#[derive(Accounts)]
pub struct SetDisputeConfig<'info> {
    #[account(mut)]
    pub super_admin: Signer<'info>,
    #[account(seeds = [PROTOCOL_CONFIG_SEED], bump = protocol_config.bump,
        has_one = super_admin @ admin::UnauthorizedSuperAdmin)]
    pub protocol_config: Account<'info, ProtocolConfig>,
    #[account(init_if_needed, payer = super_admin, space = 8 + DisputeConfig::INIT_SPACE,
        seeds = [DISPUTE_CONFIG_SEED], bump)]
    pub dispute_config: Account<'info, DisputeConfig>,
    pub system_program: Program<'info, System>,
}

/// Creates or updates the dispute settings.
///
/// # Inputs
/// The super-admin (paying rent on first use), both windows and the ruling
/// deadline in seconds, the bond in whole tokens and the treasury wallet.
/// # Errors
/// Not the super-admin; a period outside 1 second to 30 days; a zero bond; or
/// a default treasury.
/// # Returns
/// `Ok(())`. New values apply to later proposals and disputes only.
pub fn handle_set_dispute_config(
    ctx: Context<SetDisputeConfig>,
    club_window_seconds: u64,
    regular_window_seconds: u64,
    bond_tokens: u64,
    ruling_deadline_seconds: u64,
    treasury: Pubkey,
) -> Result<()> {
    let period = 1..=MAX_DISPUTE_PERIOD_SECONDS;
    require!(
        period.contains(&club_window_seconds)
            && period.contains(&regular_window_seconds)
            && period.contains(&ruling_deadline_seconds)
            && bond_tokens >= 1
            && treasury != Pubkey::default(),
        dispute::InvalidDisputeConfig
    );
    let config = &mut ctx.accounts.dispute_config;
    config.club_window_seconds = club_window_seconds;
    config.regular_window_seconds = regular_window_seconds;
    config.bond_tokens = bond_tokens;
    config.ruling_deadline_seconds = ruling_deadline_seconds;
    config.treasury = treasury;
    config.bump = ctx.bumps.dispute_config;
    Ok(())
}

// ----- Shared by proposals and finalization -----

/// Prepares a market's dispute record for a (corrected) proposal: a new record
/// takes the window for its kind of market; an open dispute blocks the resolver.
pub(crate) fn prepare_proposal(
    record: &mut MarketDispute,
    market: Pubkey,
    club_market: bool,
    config: &DisputeConfig,
    bump: u8,
) -> Result<()> {
    if record.market == Pubkey::default() {
        record.market = market;
        record.club_market = club_market;
        record.window_seconds = if club_market {
            config.club_window_seconds
        } else {
            config.regular_window_seconds
        };
        record.state = DisputeState::None;
        record.bump = bump;
    }
    require_keys_eq!(record.market, market, dispute::DisputeUnavailable);
    require!(record.state != DisputeState::Open, dispute::DisputeOpen);
    Ok(())
}

/// Reads the finalization gate from a market's dispute-record address.
/// An empty address means the proposal predates disputes: the old rule applies.
pub(crate) fn gate(record: &AccountInfo) -> Result<Option<DisputeGate>> {
    if record.data_is_empty() {
        return Ok(None);
    }
    require_keys_eq!(*record.owner, crate::ID, dispute::DisputeUnavailable);
    let data = record.try_borrow_data()?;
    let record = MarketDispute::try_deserialize(&mut &data[..])?;
    Ok(Some(DisputeGate {
        window_seconds: record.window_seconds,
        open: record.state == DisputeState::Open,
    }))
}

/// Counts or uncounts a club market in its club's `dispute_holds`. Other
/// markets need no club.
///
/// # Errors
/// The club is missing or is not the market's.
fn set_club_hold(
    record: &mut MarketDispute,
    binding: &AccountInfo,
    club_account: &mut Option<Box<Account<Club>>>,
    held: bool,
) -> Result<()> {
    if !record.club_market {
        return Ok(());
    }
    let club_account = club_account.as_mut().ok_or(club::InvalidClubMarket)?;
    let binding = ClubMarket::try_deserialize(&mut &binding.try_borrow_data()?[..])?;
    require_keys_eq!(binding.club, club_account.key(), club::InvalidClubMarket);
    if record.club_held != held {
        let holds = club_account.dispute_holds;
        club_account.dispute_holds = if held {
            holds.checked_add(1)
        } else {
            holds.checked_sub(1)
        }
        .ok_or(club::ClubCounterMismatch)?;
        record.club_held = held;
    }
    Ok(())
}

// ----- Opening -----

/// Opens a dispute: checks the window and posts the bond.
#[allow(clippy::too_many_arguments)]
fn open<'info, M: ResolutionMarket>(
    market: &M,
    record: &mut MarketDispute,
    config: &DisputeConfig,
    mint: &Account<'info, Mint>,
    disputer: &Signer<'info>,
    disputer_token: &Account<'info, TokenAccount>,
    bond_vault: &Account<'info, TokenAccount>,
    token_program: &Program<'info, Token>,
    holds_contracts: bool,
) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    require!(
        market.status() == PredictionStatus::Proposed
            && market.final_outcome().is_none()
            && record.state == DisputeState::None
            && now < resolution::dispute_window_end(market, record.window_seconds)?,
        dispute::DisputeUnavailable
    );
    require!(holds_contracts, dispute::DisputerHoldsNothing);
    let bond = config
        .bond_tokens
        .checked_mul(
            10u64
                .checked_pow(mint.decimals as u32)
                .ok_or(dispute::InvalidDisputeConfig)?,
        )
        .ok_or(dispute::InvalidDisputeConfig)?;
    transfer(
        CpiContext::new(
            token_program.key(),
            Transfer {
                from: disputer_token.to_account_info(),
                to: bond_vault.to_account_info(),
                authority: disputer.to_account_info(),
            },
        ),
        bond,
    )?;
    let deadline = i64::try_from(config.ruling_deadline_seconds)
        .ok()
        .and_then(|d| now.checked_add(d))
        .ok_or(dispute::InvalidDisputeConfig)?;
    record.state = DisputeState::Open;
    record.disputer = disputer.key();
    record.bond_mint = mint.key();
    record.bond_amount = bond;
    record.opened_at = now;
    record.ruling_deadline = deadline;
    record.extension_seconds = config.ruling_deadline_seconds;
    Ok(())
}

#[derive(Accounts)]
pub struct OpenPredictionDispute<'info> {
    #[account(mut)]
    pub disputer: Signer<'info>,
    /// A public or club binary market; the record and position derive from it.
    pub market: Box<Account<'info, PredictionMarket>>,
    #[account(mut, seeds = [MARKET_DISPUTE_SEED, market.key().as_ref()], bump = dispute.bump)]
    pub dispute: Box<Account<'info, MarketDispute>>,
    #[account(seeds = [PREDICTION_POSITION_SEED, market.key().as_ref(), disputer.key().as_ref()],
        bump = position.bump)]
    pub position: Box<Account<'info, PredictionPosition>>,
    #[account(seeds = [DISPUTE_CONFIG_SEED], bump = dispute_config.bump)]
    pub dispute_config: Box<Account<'info, DisputeConfig>>,
    #[account(address = market.collateral_mint)]
    pub mint: Box<Account<'info, Mint>>,
    #[account(mut, token::mint = mint, token::authority = disputer)]
    pub disputer_token: Box<Account<'info, TokenAccount>>,
    #[account(init_if_needed, payer = disputer,
        seeds = [DISPUTE_BOND_SEED, market.key().as_ref()], bump,
        token::mint = mint, token::authority = dispute)]
    pub bond_vault: Box<Account<'info, TokenAccount>>,
    /// CHECK: The market's club binding PDA; empty for a public market.
    #[account(seeds = [CLUB_MARKET_SEED, market.key().as_ref()], bump)]
    pub club_market: UncheckedAccount<'info>,
    /// The market's club; required for a club market.
    #[account(mut)]
    pub club: Option<Box<Account<'info, Club>>>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

/// Disputes a binary market's pending proposal.
///
/// # Inputs
/// A holder of the market's contracts, the market, its dispute record, the
/// holder's position, the dispute settings, the collateral mint, the holder's
/// token account and the bond vault (created here).
/// # Errors
/// No pending proposal, the window has ended, the market was already disputed,
/// the position is empty, or the bond cannot be paid.
/// # Returns
/// `Ok(())` with the bond held and the dispute open.
pub fn handle_open_prediction_dispute(ctx: Context<OpenPredictionDispute>) -> Result<()> {
    let p = &ctx.accounts.position;
    let holds = p.holds_contracts();
    open(
        &**ctx.accounts.market,
        &mut ctx.accounts.dispute,
        &ctx.accounts.dispute_config,
        &ctx.accounts.mint,
        &ctx.accounts.disputer,
        &ctx.accounts.disputer_token,
        &ctx.accounts.bond_vault,
        &ctx.accounts.token_program,
        holds,
    )?;
    set_club_hold(
        &mut ctx.accounts.dispute,
        &ctx.accounts.club_market,
        &mut ctx.accounts.club,
        true,
    )
}

#[derive(Accounts)]
pub struct OpenMultiOutcomeDispute<'info> {
    #[account(mut)]
    pub disputer: Signer<'info>,
    /// A public or club multi-outcome market; the record and position derive from it.
    pub market: Box<Account<'info, MultiOutcomeMarket>>,
    #[account(mut, seeds = [MARKET_DISPUTE_SEED, market.key().as_ref()], bump = dispute.bump)]
    pub dispute: Box<Account<'info, MarketDispute>>,
    #[account(seeds = [MULTI_OUTCOME_POSITION_SEED, market.key().as_ref(), disputer.key().as_ref()],
        bump = position.bump)]
    pub position: Box<Account<'info, MultiOutcomePosition>>,
    #[account(seeds = [DISPUTE_CONFIG_SEED], bump = dispute_config.bump)]
    pub dispute_config: Box<Account<'info, DisputeConfig>>,
    #[account(address = market.collateral_mint)]
    pub mint: Box<Account<'info, Mint>>,
    #[account(mut, token::mint = mint, token::authority = disputer)]
    pub disputer_token: Box<Account<'info, TokenAccount>>,
    #[account(init_if_needed, payer = disputer,
        seeds = [DISPUTE_BOND_SEED, market.key().as_ref()], bump,
        token::mint = mint, token::authority = dispute)]
    pub bond_vault: Box<Account<'info, TokenAccount>>,
    /// CHECK: The market's club binding PDA; empty for a public market.
    #[account(seeds = [CLUB_MARKET_SEED, market.key().as_ref()], bump)]
    pub club_market: UncheckedAccount<'info>,
    /// The market's club; required for a club market.
    #[account(mut)]
    pub club: Option<Box<Account<'info, Club>>>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

/// Disputes a multi-outcome market's pending proposal. Same rules as binary.
pub fn handle_open_multi_outcome_dispute(ctx: Context<OpenMultiOutcomeDispute>) -> Result<()> {
    let p = &ctx.accounts.position;
    let holds = p.holds_contracts();
    open(
        &**ctx.accounts.market,
        &mut ctx.accounts.dispute,
        &ctx.accounts.dispute_config,
        &ctx.accounts.mint,
        &ctx.accounts.disputer,
        &ctx.accounts.disputer_token,
        &ctx.accounts.bond_vault,
        &ctx.accounts.token_program,
        holds,
    )?;
    set_club_hold(
        &mut ctx.accounts.dispute,
        &ctx.accounts.club_market,
        &mut ctx.accounts.club,
        true,
    )
}

// ----- Ruling and expiry -----

/// Pays out the bond and closes the vault (rent to the disputer).
fn release_bond<'info>(
    record: &Account<'info, MarketDispute>,
    bond_vault: &Account<'info, TokenAccount>,
    recipient: &Account<'info, TokenAccount>,
    disputer: &AccountInfo<'info>,
    token_program: &Program<'info, Token>,
) -> Result<()> {
    let market = record.market;
    let bump = [record.bump];
    let seeds: &[&[u8]] = &[MARKET_DISPUTE_SEED, market.as_ref(), &bump];
    let amount = bond_vault.amount;
    if amount > 0 {
        transfer(
            CpiContext::new_with_signer(
                token_program.key(),
                Transfer {
                    from: bond_vault.to_account_info(),
                    to: recipient.to_account_info(),
                    authority: record.to_account_info(),
                },
                &[seeds],
            ),
            amount,
        )?;
    }
    close_account(CpiContext::new_with_signer(
        token_program.key(),
        CloseAccount {
            account: bond_vault.to_account_info(),
            destination: disputer.clone(),
            authority: record.to_account_info(),
        },
        &[seeds],
    ))
}

/// Checks when and by whom a ruling may be made: an active admin until the end
/// of the extension, or the super-admin during the extension.
fn check_ruling_right(
    ruler: Pubkey,
    admin_record: Option<&AdminRecord>,
    super_admin: Pubkey,
    record: &MarketDispute,
    now: i64,
) -> Result<()> {
    require!(record.state == DisputeState::Open, dispute::NoOpenDispute);
    require!(now < record.ruling_end(), dispute::DisputeRulingExpired);
    let Some(admin_record) = admin_record else {
        require!(
            ruler == super_admin && now >= record.ruling_deadline,
            admin::UnauthorizedAdmin
        );
        return Ok(());
    };
    require_keys_eq!(admin_record.authority, ruler, admin::UnauthorizedAdmin);
    // A super-admin whose own admin record is disabled may still rule late.
    require!(
        admin_record.status == AdminStatus::Active
            || (ruler == super_admin && now >= record.ruling_deadline),
        admin::AdminDisabled
    );
    Ok(())
}

/// Checks the ruler is an eligible admin for this market: not its creator or a
/// resolver, not the disputer, and not holding its contracts.
fn check_ruler(
    ruler: Pubkey,
    disputer: Pubkey,
    holds_contracts: bool,
    creator: Pubkey,
    resolver: Pubkey,
    fallback: Option<&PredictionFallback>,
) -> Result<()> {
    require!(
        ruler != disputer
            && !holds_contracts
            && ruler != creator
            && ruler != resolver
            && fallback.is_none_or(|f| f.resolver != ruler),
        dispute::IneligibleDisputeRuler
    );
    Ok(())
}

/// For a club market (non-empty binding), checks the ruler is not a current or
/// recent admin of its club. Public markets pass.
fn check_binding_ruler(
    binding: &AccountInfo,
    ruler: Pubkey,
    member: &AccountInfo,
    exit: &AccountInfo,
    now: i64,
) -> Result<()> {
    if binding.data_is_empty() {
        return Ok(());
    }
    let binding = ClubMarket::try_deserialize(&mut &binding.try_borrow_data()?[..])?;
    check_club_ruler(binding.club, ruler, member, exit, now)
}

/// Checks the ruler is not an admin of the market's club, and has not been one
/// recently.
fn check_club_ruler(
    club: Pubkey,
    ruler: Pubkey,
    member: &AccountInfo,
    exit: &AccountInfo,
    now: i64,
) -> Result<()> {
    let expected = |seed: &[u8]| {
        Pubkey::find_program_address(&[seed, club.as_ref(), ruler.as_ref()], &crate::ID).0
    };
    require!(
        member.key() == expected(CLUB_MEMBER_SEED) && exit.key() == expected(CLUB_ADMIN_EXIT_SEED),
        dispute::IneligibleDisputeRuler
    );
    // An address holding only lamports has no data: it was never written.
    if !member.data_is_empty() {
        let member = ClubMember::try_deserialize(&mut &member.try_borrow_data()?[..])?;
        require!(
            member.role != ClubRole::Admin,
            dispute::IneligibleDisputeRuler
        );
    }
    if !exit.data_is_empty() {
        let exit = ClubAdminExit::try_deserialize(&mut &exit.try_borrow_data()?[..])?;
        require!(
            now.saturating_sub(exit.left_at) >= CLUB_ADMIN_EXIT_SECONDS,
            dispute::IneligibleDisputeRuler
        );
    }
    Ok(())
}

impl PredictionPosition {
    fn holds_contracts(&self) -> bool {
        [self.yes_free, self.yes_locked, self.no_free, self.no_locked]
            .iter()
            .any(|&n| n > 0)
    }
}
impl MultiOutcomePosition {
    fn holds_contracts(&self) -> bool {
        self.free.iter().chain(self.locked.iter()).any(|&n| n > 0)
    }
}
/// Reads a position that may not exist.
fn position<T: AccountDeserialize>(account: &AccountInfo) -> Result<Option<T>> {
    if account.data_is_empty() {
        return Ok(None);
    }
    Ok(Some(T::try_deserialize(
        &mut &account.try_borrow_data()?[..],
    )?))
}

/// The token account a bond goes to: the treasury's when the disputer loses
/// it, otherwise the disputer's.
fn check_recipient(
    recipient: &TokenAccount,
    record: &MarketDispute,
    config: &DisputeConfig,
    lost: bool,
) -> Result<()> {
    let owner = if lost {
        config.treasury
    } else {
        record.disputer
    };
    require!(
        recipient.owner == owner && recipient.mint == record.bond_mint,
        dispute::InvalidBondRecipient
    );
    Ok(())
}

#[derive(Accounts)]
pub struct RulePredictionDispute<'info> {
    pub admin: Signer<'info>,
    /// The admin's record; only the super-admin may rule without one.
    #[account(seeds = [ADMIN_SEED, admin.key().as_ref()], bump = admin_record.bump)]
    pub admin_record: Option<Box<Account<'info, AdminRecord>>>,
    #[account(seeds = [PROTOCOL_CONFIG_SEED], bump = protocol_config.bump)]
    pub protocol_config: Box<Account<'info, ProtocolConfig>>,
    #[account(mut)]
    pub market: Box<Account<'info, PredictionMarket>>,
    #[account(mut, seeds = [MARKET_DISPUTE_SEED, market.key().as_ref()], bump = dispute.bump)]
    pub dispute: Box<Account<'info, MarketDispute>>,
    #[account(seeds = [DISPUTE_CONFIG_SEED], bump = dispute_config.bump)]
    pub dispute_config: Box<Account<'info, DisputeConfig>>,
    /// CHECK: The market's club binding PDA; empty for a public market.
    #[account(seeds = [CLUB_MARKET_SEED, market.key().as_ref()], bump)]
    pub club_market: UncheckedAccount<'info>,
    /// CHECK: The admin's membership PDA in the market's club (verified in the
    /// handler); empty or a plain member, never a club admin.
    pub admin_club_member: UncheckedAccount<'info>,
    /// CHECK: The admin's exit PDA in the market's club (verified in the
    /// handler); empty, or old enough.
    pub admin_club_exit: UncheckedAccount<'info>,
    /// CHECK: The admin's position PDA in this market; empty or without contracts.
    #[account(seeds = [PREDICTION_POSITION_SEED, market.key().as_ref(), admin.key().as_ref()], bump)]
    pub admin_position: UncheckedAccount<'info>,
    #[account(mut, seeds = [DISPUTE_BOND_SEED, market.key().as_ref()], bump)]
    pub bond_vault: Box<Account<'info, TokenAccount>>,
    #[account(mut)]
    pub recipient: Box<Account<'info, TokenAccount>>,
    /// CHECK: The disputer; receives the bond vault's rent.
    #[account(mut, address = dispute.disputer @ dispute::InvalidBondRecipient)]
    pub disputer: UncheckedAccount<'info>,
    /// The market's club; required for a club market.
    #[account(mut)]
    pub club: Option<Box<Account<'info, Club>>>,
    pub token_program: Program<'info, Token>,
}

/// Rules on a binary market's open dispute. The ruling is final.
///
/// # Inputs
/// An eligible active admin (or the super-admin during the extension), the market,
/// its dispute record, the settings, the
/// club binding and the admin's club membership and exit record (for club
/// markets), the admin's position, the bond
/// vault, the bond recipient (treasury when upheld, disputer otherwise) and the
/// disputer, plus the ruling.
/// # Errors
/// No open dispute; the deadline has passed; the admin is the creator, a
/// resolver, the disputer, a holder, or a current or recent club admin; an overturn to the same outcome or to Invalid; or
/// a wrong recipient.
/// # Returns
/// `Ok(())` with the market resolved, the bond paid out and, for an overturned
/// or invalid club market, the club penalty marked due.
pub fn handle_rule_prediction_dispute(
    ctx: Context<RulePredictionDispute>,
    ruling: PredictionRuling,
) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let accounts = &ctx.accounts;
    let record = &accounts.dispute;
    let market = &accounts.market;
    let admin = accounts.admin.key();
    check_ruling_right(
        admin,
        accounts.admin_record.as_deref().map(|r| &**r),
        accounts.protocol_config.super_admin,
        record,
        now,
    )?;
    check_ruler(
        admin,
        record.disputer,
        position::<PredictionPosition>(&accounts.admin_position)?
            .is_some_and(|p| p.holds_contracts()),
        market.authority,
        market.resolver,
        market.fallback.as_ref(),
    )?;
    // Club admins may not rule on their own club's markets.
    check_binding_ruler(
        &accounts.club_market,
        admin,
        &accounts.admin_club_member,
        &accounts.admin_club_exit,
        now,
    )?;
    let (proposed, _) = market.proposal().ok_or(dispute::NoOpenDispute)?;
    let (outcome, state) = match ruling {
        PredictionRuling::Uphold => (proposed, DisputeState::Upheld),
        PredictionRuling::Overturn(outcome) => {
            require!(
                outcome != proposed && outcome != PredictionResolution::Invalid,
                dispute::InvalidDisputeRuling
            );
            (outcome, DisputeState::Overturned)
        }
        PredictionRuling::Invalid => (PredictionResolution::Invalid, DisputeState::Invalidated),
    };
    check_recipient(
        &accounts.recipient,
        record,
        &accounts.dispute_config,
        state == DisputeState::Upheld,
    )?;
    release_bond(
        &accounts.dispute,
        &accounts.bond_vault,
        &accounts.recipient,
        &accounts.disputer.to_account_info(),
        &accounts.token_program,
    )?;
    let accounts = ctx.accounts;
    let market = &mut accounts.market;
    market.set_final_outcome(outcome);
    market.set_status(PredictionStatus::Resolved);
    let record = &mut accounts.dispute;
    record.club_penalty_due = record.club_market && state != DisputeState::Upheld;
    record.state = state;
    record.ruled_by = Some(admin);
    // A penalty that is due keeps holding the deposit until it is collected.
    let held = record.club_penalty_due;
    set_club_hold(record, &accounts.club_market, &mut accounts.club, held)
}

#[derive(Accounts)]
pub struct RuleMultiOutcomeDispute<'info> {
    pub admin: Signer<'info>,
    /// The admin's record; only the super-admin may rule without one.
    #[account(seeds = [ADMIN_SEED, admin.key().as_ref()], bump = admin_record.bump)]
    pub admin_record: Option<Box<Account<'info, AdminRecord>>>,
    #[account(seeds = [PROTOCOL_CONFIG_SEED], bump = protocol_config.bump)]
    pub protocol_config: Box<Account<'info, ProtocolConfig>>,
    /// A public or club multi-outcome market.
    #[account(mut)]
    pub market: Box<Account<'info, MultiOutcomeMarket>>,
    #[account(mut, seeds = [MARKET_DISPUTE_SEED, market.key().as_ref()], bump = dispute.bump)]
    pub dispute: Box<Account<'info, MarketDispute>>,
    #[account(seeds = [DISPUTE_CONFIG_SEED], bump = dispute_config.bump)]
    pub dispute_config: Box<Account<'info, DisputeConfig>>,
    /// CHECK: The market's club binding PDA; empty for a public market.
    #[account(seeds = [CLUB_MARKET_SEED, market.key().as_ref()], bump)]
    pub club_market: UncheckedAccount<'info>,
    /// CHECK: The admin's membership PDA in the market's club (verified in the
    /// handler); empty or a plain member, never a club admin.
    pub admin_club_member: UncheckedAccount<'info>,
    /// CHECK: The admin's exit PDA in the market's club (verified in the
    /// handler); empty, or old enough.
    pub admin_club_exit: UncheckedAccount<'info>,
    /// CHECK: The admin's position PDA in this market; empty or without contracts.
    #[account(seeds = [MULTI_OUTCOME_POSITION_SEED, market.key().as_ref(), admin.key().as_ref()], bump)]
    pub admin_position: UncheckedAccount<'info>,
    #[account(mut, seeds = [DISPUTE_BOND_SEED, market.key().as_ref()], bump)]
    pub bond_vault: Box<Account<'info, TokenAccount>>,
    #[account(mut)]
    pub recipient: Box<Account<'info, TokenAccount>>,
    /// CHECK: The disputer; receives the bond vault's rent.
    #[account(mut, address = dispute.disputer @ dispute::InvalidBondRecipient)]
    pub disputer: UncheckedAccount<'info>,
    /// The market's club; required for a club market.
    #[account(mut)]
    pub club: Option<Box<Account<'info, Club>>>,
    pub token_program: Program<'info, Token>,
}

/// Rules on a multi-outcome market's open dispute. The ruling is final.
/// Same rules as binary; an overturn names a valid outcome other than the
/// proposed winner.
pub fn handle_rule_multi_outcome_dispute(
    ctx: Context<RuleMultiOutcomeDispute>,
    ruling: MultiOutcomeRuling,
) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let accounts = &ctx.accounts;
    let record = &accounts.dispute;
    let market = &accounts.market;
    let admin = accounts.admin.key();
    check_ruling_right(
        admin,
        accounts.admin_record.as_deref().map(|r| &**r),
        accounts.protocol_config.super_admin,
        record,
        now,
    )?;
    check_ruler(
        admin,
        record.disputer,
        position::<MultiOutcomePosition>(&accounts.admin_position)?
            .is_some_and(|p| p.holds_contracts()),
        market.authority,
        market.terms.resolver,
        market.terms.fallback.as_ref(),
    )?;
    check_binding_ruler(
        &accounts.club_market,
        admin,
        &accounts.admin_club_member,
        &accounts.admin_club_exit,
        now,
    )?;
    let (proposed, _) = market.proposal().ok_or(dispute::NoOpenDispute)?;
    let (outcome, state) = match ruling {
        MultiOutcomeRuling::Uphold => (proposed, DisputeState::Upheld),
        MultiOutcomeRuling::Overturn(id) => {
            let count = crate::multi_outcome::MultiOutcomeEconomics::from_terms(&market.terms)?
                .outcome_count;
            let outcome = MultiOutcomeResolution::Winner(id);
            require!(
                outcome.is_valid_for(count),
                multi_errors::InvalidMultiOutcomeId
            );
            require!(outcome != proposed, dispute::InvalidDisputeRuling);
            (outcome, DisputeState::Overturned)
        }
        MultiOutcomeRuling::Invalid => (MultiOutcomeResolution::Invalid, DisputeState::Invalidated),
    };
    check_recipient(
        &accounts.recipient,
        record,
        &accounts.dispute_config,
        state == DisputeState::Upheld,
    )?;
    release_bond(
        &accounts.dispute,
        &accounts.bond_vault,
        &accounts.recipient,
        &accounts.disputer.to_account_info(),
        &accounts.token_program,
    )?;
    let key = ctx.accounts.market.key();
    let accounts = ctx.accounts;
    let market = &mut accounts.market;
    market.set_final_outcome(outcome);
    market.set_status(PredictionStatus::Resolved);
    let record = &mut accounts.dispute;
    record.club_penalty_due = record.club_market && state != DisputeState::Upheld;
    record.state = state;
    record.ruled_by = Some(admin);
    let held = record.club_penalty_due;
    set_club_hold(record, &accounts.club_market, &mut accounts.club, held)?;
    emit!(crate::MultiOutcomeResolutionEvent {
        market: key,
        outcome: Some(outcome),
        status: PredictionStatus::Resolved,
    });
    Ok(())
}

#[derive(Accounts)]
pub struct ExpirePredictionDispute<'info> {
    #[account(mut)]
    pub market: Box<Account<'info, PredictionMarket>>,
    #[account(mut, seeds = [MARKET_DISPUTE_SEED, market.key().as_ref()], bump = dispute.bump)]
    pub dispute: Box<Account<'info, MarketDispute>>,
    #[account(mut, seeds = [DISPUTE_BOND_SEED, market.key().as_ref()], bump)]
    pub bond_vault: Box<Account<'info, TokenAccount>>,
    #[account(seeds = [DISPUTE_CONFIG_SEED], bump = dispute_config.bump)]
    pub dispute_config: Box<Account<'info, DisputeConfig>>,
    /// The treasury's token account for the bond mint, or the disputer's for a
    /// dispute without an extension (checked in the handler).
    #[account(mut)]
    pub recipient: Box<Account<'info, TokenAccount>>,
    /// CHECK: The disputer; receives the bond vault's rent.
    #[account(mut, address = dispute.disputer @ dispute::InvalidBondRecipient)]
    pub disputer: UncheckedAccount<'info>,
    /// CHECK: The market's club binding PDA; empty for a public market.
    #[account(seeds = [CLUB_MARKET_SEED, market.key().as_ref()], bump)]
    pub club_market: UncheckedAccount<'info>,
    /// The market's club; required for a club market.
    #[account(mut)]
    pub club: Option<Box<Account<'info, Club>>>,
    pub token_program: Program<'info, Token>,
}

/// Makes a binary market invalid when nobody ruled on its dispute in time.
/// Anyone may call it, after the extension. The bond goes to the treasury, so
/// that stalling a losing market to an invalid payout is not free. No club
/// penalty applies, because nobody found the club wrong.
pub fn handle_expire_prediction_dispute(ctx: Context<ExpirePredictionDispute>) -> Result<()> {
    expire_checks(
        &ctx.accounts.dispute,
        &ctx.accounts.recipient,
        &ctx.accounts.dispute_config,
    )?;
    release_bond(
        &ctx.accounts.dispute,
        &ctx.accounts.bond_vault,
        &ctx.accounts.recipient,
        &ctx.accounts.disputer.to_account_info(),
        &ctx.accounts.token_program,
    )?;
    let market = &mut ctx.accounts.market;
    market.set_final_outcome(PredictionResolution::Invalid);
    market.set_status(PredictionStatus::Resolved);
    let accounts = ctx.accounts;
    accounts.dispute.state = DisputeState::Expired;
    set_club_hold(
        &mut accounts.dispute,
        &accounts.club_market,
        &mut accounts.club,
        false,
    )
}

#[derive(Accounts)]
pub struct ExpireMultiOutcomeDispute<'info> {
    /// A public or club multi-outcome market.
    #[account(mut)]
    pub market: Box<Account<'info, MultiOutcomeMarket>>,
    #[account(mut, seeds = [MARKET_DISPUTE_SEED, market.key().as_ref()], bump = dispute.bump)]
    pub dispute: Box<Account<'info, MarketDispute>>,
    #[account(mut, seeds = [DISPUTE_BOND_SEED, market.key().as_ref()], bump)]
    pub bond_vault: Box<Account<'info, TokenAccount>>,
    #[account(seeds = [DISPUTE_CONFIG_SEED], bump = dispute_config.bump)]
    pub dispute_config: Box<Account<'info, DisputeConfig>>,
    /// The treasury's token account for the bond mint, or the disputer's for a
    /// dispute without an extension (checked in the handler).
    #[account(mut)]
    pub recipient: Box<Account<'info, TokenAccount>>,
    /// CHECK: The disputer; receives the bond vault's rent.
    #[account(mut, address = dispute.disputer @ dispute::InvalidBondRecipient)]
    pub disputer: UncheckedAccount<'info>,
    /// CHECK: The market's club binding PDA; empty for a public market.
    #[account(seeds = [CLUB_MARKET_SEED, market.key().as_ref()], bump)]
    pub club_market: UncheckedAccount<'info>,
    /// The market's club; required for a club market.
    #[account(mut)]
    pub club: Option<Box<Account<'info, Club>>>,
    pub token_program: Program<'info, Token>,
}

/// Makes a multi-outcome market invalid when nobody ruled in time.
pub fn handle_expire_multi_outcome_dispute(ctx: Context<ExpireMultiOutcomeDispute>) -> Result<()> {
    expire_checks(
        &ctx.accounts.dispute,
        &ctx.accounts.recipient,
        &ctx.accounts.dispute_config,
    )?;
    release_bond(
        &ctx.accounts.dispute,
        &ctx.accounts.bond_vault,
        &ctx.accounts.recipient,
        &ctx.accounts.disputer.to_account_info(),
        &ctx.accounts.token_program,
    )?;
    let key = ctx.accounts.market.key();
    let market = &mut ctx.accounts.market;
    market.set_final_outcome(MultiOutcomeResolution::Invalid);
    market.set_status(PredictionStatus::Resolved);
    let accounts = ctx.accounts;
    accounts.dispute.state = DisputeState::Expired;
    set_club_hold(
        &mut accounts.dispute,
        &accounts.club_market,
        &mut accounts.club,
        false,
    )?;
    emit!(crate::MultiOutcomeResolutionEvent {
        market: key,
        outcome: Some(MultiOutcomeResolution::Invalid),
        status: PredictionStatus::Resolved,
    });
    Ok(())
}

fn expire_checks(
    record: &MarketDispute,
    recipient: &TokenAccount,
    config: &DisputeConfig,
) -> Result<()> {
    require!(record.state == DisputeState::Open, dispute::NoOpenDispute);
    require!(
        Clock::get()?.unix_timestamp >= record.ruling_end(),
        dispute::DisputeRulingNotExpired
    );
    check_recipient(recipient, record, config, record.expiry_forfeits_bond())
}

// ----- Stranded markets -----

#[derive(Accounts)]
pub struct VoidStrandedPrediction<'info> {
    pub admin: Signer<'info>,
    #[account(seeds = [ADMIN_SEED, admin.key().as_ref()], bump = admin_record.bump,
        constraint = admin_record.authority == admin.key() @ admin::UnauthorizedAdmin,
        constraint = admin_record.status == AdminStatus::Active @ admin::AdminDisabled)]
    pub admin_record: Box<Account<'info, AdminRecord>>,
    /// A public or club binary market.
    #[account(mut)]
    pub market: Box<Account<'info, PredictionMarket>>,
    /// CHECK: The market's club binding PDA; empty for a public market.
    #[account(seeds = [CLUB_MARKET_SEED, market.key().as_ref()], bump)]
    pub club_market: UncheckedAccount<'info>,
    /// CHECK: The admin's membership PDA in the market's club (verified in the handler).
    pub admin_club_member: UncheckedAccount<'info>,
    /// CHECK: The admin's exit PDA in the market's club (verified in the handler).
    pub admin_club_exit: UncheckedAccount<'info>,
    /// CHECK: The admin's position PDA in this market; empty or without contracts.
    #[account(seeds = [PREDICTION_POSITION_SEED, market.key().as_ref(), admin.key().as_ref()], bump)]
    pub admin_position: UncheckedAccount<'info>,
}

/// Voids a binary market nobody proposed an outcome for, 60 days after it could
/// have been resolved, so that its holders get the Invalid payout.
///
/// # Inputs
/// An active admin, the market, its club binding with the admin's membership and
/// exit record (for club markets) and the admin's position.
/// # Errors
/// Too early, a proposal exists, or the admin could not rule on its dispute: a
/// resolver must not be able to void a market by staying silent.
/// # Returns
/// `Ok(())` with the market resolved as Invalid. No funds move.
pub fn handle_void_stranded_prediction(ctx: Context<VoidStrandedPrediction>) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let accounts = ctx.accounts;
    let ruler = accounts.admin.key();
    check_ruler(
        ruler,
        Pubkey::default(),
        position::<PredictionPosition>(&accounts.admin_position)?
            .is_some_and(|p| p.holds_contracts()),
        accounts.market.authority,
        accounts.market.resolver,
        accounts.market.fallback.as_ref(),
    )?;
    check_binding_ruler(
        &accounts.club_market,
        ruler,
        &accounts.admin_club_member,
        &accounts.admin_club_exit,
        now,
    )?;
    resolution::void_stranded(&mut **accounts.market, now)
}

#[derive(Accounts)]
pub struct VoidStrandedMultiOutcome<'info> {
    pub admin: Signer<'info>,
    #[account(seeds = [ADMIN_SEED, admin.key().as_ref()], bump = admin_record.bump,
        constraint = admin_record.authority == admin.key() @ admin::UnauthorizedAdmin,
        constraint = admin_record.status == AdminStatus::Active @ admin::AdminDisabled)]
    pub admin_record: Box<Account<'info, AdminRecord>>,
    /// A public or club multi-outcome market.
    #[account(mut)]
    pub market: Box<Account<'info, MultiOutcomeMarket>>,
    /// CHECK: The market's club binding PDA; empty for a public market.
    #[account(seeds = [CLUB_MARKET_SEED, market.key().as_ref()], bump)]
    pub club_market: UncheckedAccount<'info>,
    /// CHECK: The admin's membership PDA in the market's club (verified in the handler).
    pub admin_club_member: UncheckedAccount<'info>,
    /// CHECK: The admin's exit PDA in the market's club (verified in the handler).
    pub admin_club_exit: UncheckedAccount<'info>,
    /// CHECK: The admin's position PDA in this market; empty or without contracts.
    #[account(seeds = [MULTI_OUTCOME_POSITION_SEED, market.key().as_ref(), admin.key().as_ref()], bump)]
    pub admin_position: UncheckedAccount<'info>,
}

/// Voids a multi-outcome market nobody proposed an outcome for. Same rules as binary.
pub fn handle_void_stranded_multi_outcome(ctx: Context<VoidStrandedMultiOutcome>) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let key = ctx.accounts.market.key();
    let accounts = ctx.accounts;
    check_ruler(
        accounts.admin.key(),
        Pubkey::default(),
        position::<MultiOutcomePosition>(&accounts.admin_position)?
            .is_some_and(|p| p.holds_contracts()),
        accounts.market.authority,
        accounts.market.terms.resolver,
        accounts.market.terms.fallback.as_ref(),
    )?;
    check_binding_ruler(
        &accounts.club_market,
        accounts.admin.key(),
        &accounts.admin_club_member,
        &accounts.admin_club_exit,
        now,
    )?;
    resolution::void_stranded(&mut **accounts.market, now)?;
    emit!(crate::MultiOutcomeResolutionEvent {
        market: key,
        outcome: Some(MultiOutcomeResolution::Invalid),
        status: PredictionStatus::Resolved,
    });
    Ok(())
}
