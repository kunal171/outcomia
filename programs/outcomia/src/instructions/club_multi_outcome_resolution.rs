//! Resolution of club multi-outcome markets (#68, MC4).
//!
//! The same rules as binary club markets: any current club admin proposes or
//! corrects under the market's published schedule, with the club dispute
//! window; finalization is permissionless; there is no fallback. Disputes use
//! the shared multi-outcome dispute instructions, which take the club
//! accounts. Settling a finished market frees it from the club's live count;
//! it needs the club's fee share withdrawn first, as for binary club markets.

use anchor_lang::prelude::*;
use anchor_spl::token::{Mint, Token, TokenAccount};

use crate::{
    constants::*,
    errors::{admin, club, multi_outcome as multi},
    multi_outcome::MultiOutcomeEconomics,
    resolution,
    state::*,
};

#[derive(Accounts)]
pub struct ProposeClubMultiOutcome<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(seeds = [CLUB_MARKET_SEED, market.key().as_ref()], bump = club_market.bump,
        has_one = market @ club::InvalidClubMarket)]
    pub club_market: Box<Account<'info, ClubMarket>>,
    #[account(mut, seeds = [CLUB_MULTI_OUTCOME_MARKET_SEED, market.market_id.as_ref()],
        bump = market.bump)]
    pub market: Box<Account<'info, MultiOutcomeMarket>>,
    #[account(seeds = [CLUB_MEMBER_SEED, club_market.club.as_ref(), admin.key().as_ref()],
        bump = admin_member.bump,
        constraint = admin_member.role == ClubRole::Admin @ club::UnauthorizedClubAdmin)]
    pub admin_member: Box<Account<'info, ClubMember>>,
    #[account(seeds = [DISPUTE_CONFIG_SEED], bump = dispute_config.bump)]
    pub dispute_config: Box<Account<'info, DisputeConfig>>,
    #[account(init_if_needed, payer = admin, space = 8 + MarketDispute::INIT_SPACE,
        seeds = [MARKET_DISPUTE_SEED, market.key().as_ref()], bump)]
    pub dispute: Box<Account<'info, MarketDispute>>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct AdvanceClubMultiOutcome<'info> {
    #[account(mut, seeds = [CLUB_MULTI_OUTCOME_MARKET_SEED, market.market_id.as_ref()],
        bump = market.bump)]
    pub market: Box<Account<'info, MultiOutcomeMarket>>,
    /// CHECK: The market's dispute record PDA; created by the first proposal.
    #[account(seeds = [MARKET_DISPUTE_SEED, market.key().as_ref()], bump)]
    pub dispute: UncheckedAccount<'info>,
}

/// Publishes or corrects an evidence-backed outcome; corrections restart the delay.
///
/// # Inputs
/// A current club admin, the club market, outcome, evidence URI and hash, correction flag.
/// # Errors
/// Signer is not an admin of the market's club; the outcome is not on the
/// market's list; the window is not open or has closed; the state does not
/// accept this proposal; or the evidence is invalid.
/// # Returns
/// Proposed state with one complete replacement proposal; no funds move.
pub fn handle_propose_club_multi_outcome(
    ctx: Context<ProposeClubMultiOutcome>,
    outcome: MultiOutcomeResolution,
    evidence_uri: String,
    evidence_hash: [u8; 32],
    correction: bool,
) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let key = ctx.accounts.market.key();
    // Club markets get the longer club dispute window.
    super::disputes::prepare_proposal(
        &mut ctx.accounts.dispute,
        key,
        true,
        &ctx.accounts.dispute_config,
        ctx.bumps.dispute,
    )?;
    let m: &mut MultiOutcomeMarket = &mut ctx.accounts.market;
    // Authority comes from the club membership; the stored resolver is passed
    // only so the shared check applies the market's published timing.
    let stored_resolver = m.terms.resolver;
    resolution::resolver_window(m, stored_resolver, now)?;
    let count = MultiOutcomeEconomics::from_terms(&m.terms)?.outcome_count;
    require!(outcome.is_valid_for(count), multi::InvalidMultiOutcomeId);
    resolution::check_proposal_state(m, now, correction)?;
    resolution::validate_evidence(&evidence_uri, &evidence_hash)?;
    m.proposal = Some(MultiOutcomeProposal {
        outcome,
        proposed_at: now,
        evidence_uri,
        evidence_hash,
    });
    resolution::mark_proposed(m)?;
    emit!(crate::MultiOutcomeResolutionEvent {
        market: key,
        outcome: Some(outcome),
        status: m.status
    });
    Ok(())
}

/// Advances a published clock: 0 freezes at cutoff, 2 finalizes a mature proposal.
/// Fallback actions fail because club markets have no fallback.
///
/// # Errors
/// Wrong state, missing or immature proposal, an open dispute, or an action
/// needing a fallback.
/// # Returns
/// One monotonic lifecycle transition; no funds move.
pub fn handle_advance_club_multi_outcome(
    ctx: Context<AdvanceClubMultiOutcome>,
    action: u8,
) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let key = ctx.accounts.market.key();
    let gate = super::disputes::gate(&ctx.accounts.dispute)?;
    let m: &mut MultiOutcomeMarket = &mut ctx.accounts.market;
    resolution::advance(m, action, now, gate)?;
    emit!(crate::MultiOutcomeResolutionEvent {
        market: key,
        outcome: m.final_outcome,
        status: m.status
    });
    Ok(())
}

#[derive(Accounts)]
pub struct SettleClubMultiOutcomeMarket<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(mut)]
    pub club: Box<Account<'info, Club>>,
    #[account(seeds = [CLUB_MARKET_SEED, market.key().as_ref()], bump = club_market.bump,
        has_one = club @ club::InvalidClubMarket, has_one = market @ club::InvalidClubMarket)]
    pub club_market: Box<Account<'info, ClubMarket>>,
    #[account(seeds = [CLUB_MULTI_OUTCOME_MARKET_SEED, market.market_id.as_ref()],
        bump = market.bump)]
    pub market: Box<Account<'info, MultiOutcomeMarket>>,
    /// CHECK: The market's dispute record PDA; empty if it was never proposed.
    #[account(seeds = [MARKET_DISPUTE_SEED, market.key().as_ref()], bump)]
    pub dispute: UncheckedAccount<'info>,
    #[account(init, payer = payer, space = 8 + ClubMarketSettlement::INIT_SPACE,
        seeds = [CLUB_MARKET_SETTLED_SEED, club_market.key().as_ref()], bump)]
    pub settlement: Box<Account<'info, ClubMarketSettlement>>,
    pub system_program: Program<'info, System>,
}

/// Settles a finished club multi-outcome market so it no longer blocks
/// closing the club. Same rules as binary club markets; anyone may call it.
///
/// # Errors
/// - the club's market count is not recorded yet;
/// - the market is neither resolved nor an unopened, empty draft past its
///   close time;
/// - its club fees are not withdrawn;
/// - it has a penalty that is not collected yet;
/// - it was already settled (the record exists).
/// # Returns
/// `Ok(())` with the record created and the club's live markets reduced by one.
/// Holders still redeem as before.
pub fn handle_settle_club_multi_outcome_market(
    ctx: Context<SettleClubMultiOutcomeMarket>,
) -> Result<()> {
    require!(
        ctx.accounts.club.live_markets_ready,
        club::ClubMarketCountNotSet
    );
    let market = &ctx.accounts.market;
    let now = Clock::get()?.unix_timestamp;
    let finished = match market.status {
        PredictionStatus::Resolved => true,
        // A draft can never open after its close time; settle it only if empty.
        PredictionStatus::Draft => {
            now >= market.terms.close_ts
                && market.supplies.iter().all(|&s| s == 0)
                && market.backing_reserve == 0
        }
        _ => false,
    };
    require!(finished, club::ClubMarketNotFinished);
    require!(
        ctx.accounts.club_market.accrued_club_fees == 0,
        club::ClubFeesNotWithdrawn
    );
    let dispute = ctx.accounts.dispute.to_account_info();
    if !dispute.data_is_empty() {
        let dispute = MarketDispute::try_deserialize(&mut &dispute.try_borrow_data()?[..])?;
        require!(!dispute.club_penalty_due, club::ClubDisputeHold);
    }
    ctx.accounts.settlement.set_inner(ClubMarketSettlement {
        club_market: ctx.accounts.club_market.key(),
        settled_at: now,
        bump: ctx.bumps.settlement,
    });
    let club = &mut ctx.accounts.club;
    club.live_markets = club
        .live_markets
        .checked_sub(1)
        .ok_or(club::ClubCounterMismatch)?;
    Ok(())
}

// ----- Fees -----

#[derive(Accounts)]
pub struct WithdrawClubMultiOutcomeFees<'info> {
    pub owner: Signer<'info>,
    #[account(has_one = owner @ club::UnauthorizedClubOwner)]
    pub club: Box<Account<'info, Club>>,
    #[account(mut, seeds = [CLUB_MARKET_SEED, market.key().as_ref()], bump = club_market.bump,
        has_one = club @ club::InvalidClubMarket, has_one = market @ club::InvalidClubMarket)]
    pub club_market: Box<Account<'info, ClubMarket>>,
    #[account(seeds = [CLUB_MULTI_OUTCOME_MARKET_SEED, market.market_id.as_ref()],
        bump = market.bump)]
    pub market: Box<Account<'info, MultiOutcomeMarket>>,
    #[account(address = market.collateral_mint)]
    pub mint: Box<Account<'info, Mint>>,
    #[account(mut, token::mint = mint, token::authority = owner)]
    pub destination: Box<Account<'info, TokenAccount>>,
    /// CHECK: Mint-specific global vault authority.
    #[account(seeds = [ASSET_AUTHORITY_SEED, mint.key().as_ref()], bump)]
    pub vault_authority: UncheckedAccount<'info>,
    #[account(mut, seeds = [ASSET_VAULT_SEED, mint.key().as_ref()], bump,
        token::mint = mint, token::authority = vault_authority)]
    pub asset_vault: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
}

/// Withdraws the club's accrued fee share from one club multi-outcome market.
///
/// # Errors
/// Signer is not the club owner, a foreign market, zero or excess amount, or CPI failure.
/// # Returns
/// `Ok(())` with the club fee claim and physical custody reduced equally.
pub fn handle_withdraw_club_multi_outcome_fees(
    ctx: Context<WithdrawClubMultiOutcomeFees>,
    amount: u64,
) -> Result<()> {
    let a = &mut *ctx.accounts;
    super::club_fees::pay_out(
        &mut a.club_market.accrued_club_fees,
        amount,
        &a.mint,
        a.destination.to_account_info(),
        a.vault_authority.to_account_info(),
        ctx.bumps.vault_authority,
        a.asset_vault.to_account_info(),
        a.token_program.key(),
    )
}

#[derive(Accounts)]
pub struct WithdrawClubMultiOutcomeBookFees<'info> {
    pub super_admin: Signer<'info>,
    #[account(seeds = [PROTOCOL_CONFIG_SEED], bump = protocol_config.bump,
        has_one = super_admin @ admin::UnauthorizedAdmin)]
    pub protocol_config: Box<Account<'info, ProtocolConfig>>,
    #[account(seeds = [CLUB_MULTI_OUTCOME_MARKET_SEED, market.market_id.as_ref()],
        bump = market.bump)]
    pub market: Box<Account<'info, MultiOutcomeMarket>>,
    #[account(mut, seeds = [MULTI_OUTCOME_BOOK_SEED, market.key().as_ref()], bump = book.bump,
        has_one = market @ multi::InvalidMultiOutcomeBook)]
    pub book: Box<Account<'info, MultiOutcomeBook>>,
    #[account(address = market.collateral_mint)]
    pub mint: Box<Account<'info, Mint>>,
    #[account(mut, token::mint = mint, token::authority = super_admin)]
    pub destination: Box<Account<'info, TokenAccount>>,
    /// CHECK: Mint-specific global vault authority.
    #[account(seeds = [ASSET_AUTHORITY_SEED, mint.key().as_ref()], bump)]
    pub vault_authority: UncheckedAccount<'info>,
    #[account(mut, seeds = [ASSET_VAULT_SEED, mint.key().as_ref()], bump,
        token::mint = mint, token::authority = vault_authority)]
    pub asset_vault: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
}

/// Withdraws the protocol's share of fees from a club multi-outcome book (super-admin).
///
/// # Errors
/// Signer is not the super-admin, zero or excess amount, or CPI failure.
/// # Returns
/// `Ok(())` with the book fee claim and physical custody reduced equally.
pub fn handle_withdraw_club_multi_outcome_book_fees(
    ctx: Context<WithdrawClubMultiOutcomeBookFees>,
    amount: u64,
) -> Result<()> {
    let a = &mut *ctx.accounts;
    super::club_fees::pay_out(
        &mut a.book.accrued_collateral_fees,
        amount,
        &a.mint,
        a.destination.to_account_info(),
        a.vault_authority.to_account_info(),
        ctx.bumps.vault_authority,
        a.asset_vault.to_account_info(),
        a.token_program.key(),
    )?;
    emit!(crate::MultiOutcomeFeeWithdrawnEvent {
        market: a.market.key(),
        authority: a.super_admin.key(),
        amount
    });
    Ok(())
}
