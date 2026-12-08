//! Fixed-price head-to-head predictions using the shared wallet and the
//! binary prediction resolution lifecycle.
use super::fee_sweep::sweep;
use crate::{
    constants::*,
    errors::{admin, balance, shared, OutcomiaError},
    fees::calculate_taker_fee,
    resolution,
    state::*,
};
use anchor_lang::prelude::*;
use anchor_spl::token::{Mint, Token, TokenAccount};

#[derive(Accounts)]
pub struct PairGameDay<'info> {
    #[account(mut)]
    pub caller: Signer<'info>,
    #[account(seeds = [GAMEDAY_FIXTURE_SEED, fixture.fixture_id.as_ref()], bump = fixture.bump)]
    pub fixture: Account<'info, GameDayFixture>,
    #[account(mut, has_one = fixture,
        seeds = [GAMEDAY_ENTRY_SEED, fixture.key().as_ref(), left.owner.as_ref()], bump = left.bump)]
    pub left: Account<'info, GameDayEntry>,
    #[account(mut, has_one = fixture,
        seeds = [GAMEDAY_ENTRY_SEED, fixture.key().as_ref(), right.owner.as_ref()], bump = right.bump)]
    pub right: Account<'info, GameDayEntry>,
    #[account(init, payer = caller, space = 8 + GameDayMatch::INIT_SPACE,
        seeds = [GAMEDAY_MATCH_SEED, left.key().as_ref(), right.key().as_ref()], bump)]
    pub matchup: Account<'info, GameDayMatch>,
    pub system_program: Program<'info, System>,
}

/// Before kickoff the accepting wallet signs. During the bounded draw, only
/// the fixture operator may pair entries that opted in with their signatures.
pub fn handle_pair_game_day(ctx: Context<PairGameDay>) -> Result<()> {
    let a = ctx.accounts;
    let caller = a.caller.key();
    let now = Clock::get()?.unix_timestamp;
    let kickoff = a.fixture.kickoff;
    require!(
        a.left.owner != a.right.owner
            && a.left.tier == a.right.tier
            && !a.left.refunded
            && !a.right.refunded
            && a.left.matchup.is_none()
            && a.right.matchup.is_none(),
        OutcomiaError::GameDayPairUnavailable
    );
    let allowed = if now < kickoff {
        caller == a.right.owner
            && a.left.invitee.is_none_or(|key| key == a.right.owner)
            && a.right.invitee.is_none_or(|key| key == a.left.owner)
    } else {
        caller == a.fixture.operator
            && now < kickoff.saturating_add(GAMEDAY_DRAW_SECONDS)
            && a.left.auto_match
            && a.right.auto_match
    };
    require!(allowed, OutcomiaError::GameDayPairUnavailable);

    let deadline = kickoff.saturating_add(GAMEDAY_RESULT_TIMEOUT);
    a.matchup.set_inner(GameDayMatch {
        fixture: a.fixture.key(),
        left: a.left.key(),
        right: a.right.key(),
        tier: a.left.tier,
        kickoff,
        resolver: a.fixture.operator,
        fallback: PredictionFallback {
            resolver: a.fixture.operator,
            available_ts: deadline,
            deadline_ts: Some(deadline),
        },
        phase: PredictionResolutionPhase::Primary,
        status: PredictionStatus::Open,
        proposal: None,
        final_outcome: None,
        accrued_fee: 0,
        bump: ctx.bumps.matchup,
    });
    a.left.matchup = Some(a.matchup.key());
    a.right.matchup = Some(a.matchup.key());
    Ok(())
}

#[derive(Accounts)]
pub struct ProposeGameDay<'info> {
    pub resolver: Signer<'info>,
    #[account(seeds = [ADMIN_SEED, resolver.key().as_ref()], bump = admin_record.bump,
        constraint = admin_record.authority == resolver.key() @ admin::UnauthorizedAdmin,
        constraint = admin_record.status == AdminStatus::Active @ admin::AdminDisabled)]
    pub admin_record: Account<'info, AdminRecord>,
    #[account(mut, seeds = [GAMEDAY_MATCH_SEED, matchup.left.as_ref(), matchup.right.as_ref()], bump = matchup.bump)]
    pub matchup: Box<Account<'info, GameDayMatch>>,
}

/// Uses the prediction engine's review clock. A correction restarts the
/// delay only within the engine's bounded correction window.
pub fn handle_propose_game_day(
    ctx: Context<ProposeGameDay>,
    outcome: PredictionResolution,
    evidence_uri: String,
    evidence_hash: [u8; 32],
) -> Result<()> {
    let m: &mut GameDayMatch = &mut ctx.accounts.matchup;
    let now = Clock::get()?.unix_timestamp;
    resolution::resolver_window(m, ctx.accounts.resolver.key(), now)?;
    resolution::check_proposal_state(m, now, m.proposal.is_some())?;
    resolution::validate_evidence(&evidence_uri, &evidence_hash)?;
    m.proposal = Some(PredictionProposal {
        outcome,
        proposed_at: now,
        evidence_uri,
        evidence_hash,
    });
    resolution::mark_proposed(m)
}

#[derive(Accounts)]
pub struct SettleGameDay<'info> {
    #[account(seeds = [GAMEDAY_FIXTURE_SEED, fixture.fixture_id.as_ref()], bump = fixture.bump)]
    pub fixture: Account<'info, GameDayFixture>,
    #[account(mut, has_one = fixture, has_one = left, has_one = right,
        seeds = [GAMEDAY_MATCH_SEED, left.key().as_ref(), right.key().as_ref()], bump = matchup.bump)]
    pub matchup: Box<Account<'info, GameDayMatch>>,
    #[account(constraint = left.matchup == Some(matchup.key()) @ OutcomiaError::GameDayPairUnavailable)]
    pub left: Account<'info, GameDayEntry>,
    #[account(constraint = right.matchup == Some(matchup.key()) @ OutcomiaError::GameDayPairUnavailable)]
    pub right: Account<'info, GameDayEntry>,
    #[account(mut, seeds = [ASSET_BALANCE_SEED, left.owner.as_ref(), fixture.mint.as_ref()], bump = left_balance.bump)]
    pub left_balance: Account<'info, AssetBalance>,
    #[account(mut, seeds = [ASSET_BALANCE_SEED, right.owner.as_ref(), fixture.mint.as_ref()], bump = right_balance.bump)]
    pub right_balance: Account<'info, AssetBalance>,
}

/// Settles once. The combined locked stakes become free cash and accrued
/// fees in the same vault. Invalid pays each stake back with no fee.
pub fn handle_settle_game_day(ctx: Context<SettleGameDay>) -> Result<()> {
    let a = ctx.accounts;
    let m: &mut GameDayMatch = &mut a.matchup;
    let action = if m.proposal.is_some() { 2 } else { 3 };
    resolution::advance(m, action, Clock::get()?.unix_timestamp, None)?;
    let outcome = m
        .final_outcome
        .ok_or(OutcomiaError::GameDayPairUnavailable)?;
    let stake = m.tier.stake_atoms();
    let gross = stake * 2;
    let fee = if outcome == PredictionResolution::Invalid {
        0
    } else {
        calculate_taker_fee(gross, a.fixture.winner_fee_bps)?
    };
    let (left, right) = match outcome {
        PredictionResolution::Yes => (gross - fee, 0),
        PredictionResolution::No => (0, gross - fee),
        PredictionResolution::Invalid => (stake, stake),
    };
    settle_balance(&mut a.left_balance, stake, left)?;
    settle_balance(&mut a.right_balance, stake, right)?;
    m.accrued_fee = fee;
    Ok(())
}

fn settle_balance(cash: &mut AssetBalance, stake: u64, payout: u64) -> Result<()> {
    cash.locked = cash
        .locked
        .checked_sub(stake)
        .ok_or(balance::LockedBalanceUnderflow)?;
    cash.free = cash
        .free
        .checked_add(payout)
        .ok_or(balance::FreeBalanceOverflow)?;
    Ok(())
}

#[derive(Accounts)]
pub struct SweepGameDayFees<'info> {
    #[account(seeds = [DISPUTE_CONFIG_SEED], bump = dispute_config.bump)]
    pub dispute_config: Account<'info, DisputeConfig>,
    #[account(seeds = [GAMEDAY_FIXTURE_SEED, fixture.fixture_id.as_ref()], bump = fixture.bump)]
    pub fixture: Account<'info, GameDayFixture>,
    #[account(mut, has_one = fixture,
        seeds = [GAMEDAY_MATCH_SEED, matchup.left.as_ref(), matchup.right.as_ref()], bump = matchup.bump)]
    pub matchup: Box<Account<'info, GameDayMatch>>,
    #[account(address = fixture.mint @ shared::InvalidAssetBalance)]
    pub mint: Account<'info, Mint>,
    #[account(mut, token::mint = mint, token::authority = dispute_config.treasury)]
    pub destination: Account<'info, TokenAccount>,
    /// CHECK: Canonical mint vault authority.
    #[account(seeds = [ASSET_AUTHORITY_SEED, mint.key().as_ref()], bump)]
    pub vault_authority: UncheckedAccount<'info>,
    #[account(mut, seeds = [ASSET_VAULT_SEED, mint.key().as_ref()], bump,
        token::mint = mint, token::authority = vault_authority)]
    pub asset_vault: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
}

pub fn handle_sweep_game_day_fees(ctx: Context<SweepGameDayFees>) -> Result<()> {
    let a = ctx.accounts;
    sweep(
        &mut a.matchup.accrued_fee,
        &a.mint,
        a.destination.to_account_info(),
        a.vault_authority.to_account_info(),
        ctx.bumps.vault_authority,
        a.asset_vault.to_account_info(),
        a.token_program.key(),
    )?;
    Ok(())
}
