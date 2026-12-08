//! GameDay keeps collateral in the global mint vault. Entering earmarks cash
//! in the shared wallet; refunding releases exactly that entry's lock.
use crate::{
    constants::{ADMIN_SEED, ASSET_BALANCE_SEED, CLUB_RULES_CONFIG_SEED},
    errors::{admin, balance, fee, shared, OutcomiaError},
    fees::{quoted_fee, MAX_TAKER_FEE_BPS},
    state::*,
};
use anchor_lang::prelude::*;
use anchor_spl::token::Mint;

#[derive(Accounts)]
#[instruction(fixture_id: [u8; 32])]
pub struct RegisterGameDayFixture<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(seeds = [ADMIN_SEED, admin.key().as_ref()], bump = admin_record.bump,
        constraint = admin_record.authority == admin.key() @ admin::UnauthorizedAdmin,
        constraint = admin_record.status == AdminStatus::Active @ admin::AdminDisabled)]
    pub admin_record: Account<'info, AdminRecord>,
    #[account(seeds = [CLUB_RULES_CONFIG_SEED], bump = club_rules.bump)]
    pub club_rules: Account<'info, ClubRulesConfig>,
    #[account(address = club_rules.deposit_mint @ OutcomiaError::InvalidGameDayMint)]
    pub mint: Account<'info, Mint>,
    #[account(init, payer = admin, space = 8 + GameDayFixture::INIT_SPACE,
        seeds = [GAMEDAY_FIXTURE_SEED, fixture_id.as_ref()], bump)]
    pub fixture: Account<'info, GameDayFixture>,
    pub system_program: Program<'info, System>,
}

pub fn handle_register_game_day_fixture(
    ctx: Context<RegisterGameDayFixture>,
    fixture_id: [u8; 32],
    kickoff: i64,
    roster_hash: [u8; 32],
    rules_hash: [u8; 32],
    winner_fee_bps: u16,
) -> Result<()> {
    require!(winner_fee_bps <= MAX_TAKER_FEE_BPS, fee::FeeRateTooHigh);
    require!(
        ctx.accounts.mint.decimals == 6,
        OutcomiaError::InvalidGameDayMint
    );
    require!(
        kickoff > Clock::get()?.unix_timestamp,
        OutcomiaError::GameDayEntryClosed
    );
    require!(
        fixture_id != [0; 32] && roster_hash != [0; 32] && rules_hash != [0; 32],
        OutcomiaError::InvalidGameDayCommitment
    );
    ctx.accounts.fixture.set_inner(GameDayFixture {
        fixture_id,
        mint: ctx.accounts.mint.key(),
        kickoff,
        roster_hash,
        rules_hash,
        winner_fee_bps,
        bump: ctx.bumps.fixture,
    });
    Ok(())
}

#[derive(Accounts)]
pub struct EnterGameDay<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,
    #[account(seeds = [GAMEDAY_FIXTURE_SEED, fixture.fixture_id.as_ref()], bump = fixture.bump)]
    pub fixture: Account<'info, GameDayFixture>,
    #[account(mut, seeds = [ASSET_BALANCE_SEED, owner.key().as_ref(), fixture.mint.as_ref()],
        bump = asset_balance.bump, has_one = owner @ shared::InvalidAssetBalance,
        constraint = asset_balance.mint == fixture.mint @ shared::InvalidAssetBalance)]
    pub asset_balance: Account<'info, AssetBalance>,
    #[account(init, payer = owner, space = 8 + GameDayEntry::INIT_SPACE,
        seeds = [GAMEDAY_ENTRY_SEED, fixture.key().as_ref(), owner.key().as_ref()], bump)]
    pub entry: Account<'info, GameDayEntry>,
    pub system_program: Program<'info, System>,
}

pub fn handle_enter_game_day(
    ctx: Context<EnterGameDay>,
    tier: GameDayTier,
    lineup_hash: [u8; 32],
    expected_winner_fee_bps: u16,
) -> Result<()> {
    quoted_fee(ctx.accounts.fixture.winner_fee_bps, expected_winner_fee_bps)?;
    require!(
        Clock::get()?.unix_timestamp < ctx.accounts.fixture.kickoff,
        OutcomiaError::GameDayEntryClosed
    );
    require!(
        lineup_hash != [0; 32],
        OutcomiaError::InvalidGameDayCommitment
    );
    let stake = tier.stake_atoms();
    let cash = &mut ctx.accounts.asset_balance;
    cash.free = cash
        .free
        .checked_sub(stake)
        .ok_or(balance::InsufficientFreeBalance)?;
    cash.locked = cash
        .locked
        .checked_add(stake)
        .ok_or(balance::LockedBalanceOverflow)?;
    ctx.accounts.entry.set_inner(GameDayEntry {
        fixture: ctx.accounts.fixture.key(),
        owner: ctx.accounts.owner.key(),
        tier,
        lineup_hash,
        bump: ctx.bumps.entry,
    });
    Ok(())
}

#[derive(Accounts)]
pub struct RefundGameDayEntry<'info> {
    pub caller: Signer<'info>,
    /// CHECK: Rent goes only to the recorded entry owner.
    #[account(mut, address = entry.owner)]
    pub owner: UncheckedAccount<'info>,
    #[account(seeds = [GAMEDAY_FIXTURE_SEED, fixture.fixture_id.as_ref()], bump = fixture.bump)]
    pub fixture: Account<'info, GameDayFixture>,
    #[account(mut, close = owner, has_one = fixture,
        seeds = [GAMEDAY_ENTRY_SEED, fixture.key().as_ref(), owner.key().as_ref()], bump = entry.bump)]
    pub entry: Account<'info, GameDayEntry>,
    #[account(mut, seeds = [ASSET_BALANCE_SEED, owner.key().as_ref(), fixture.mint.as_ref()],
        bump = asset_balance.bump, has_one = owner @ shared::InvalidAssetBalance,
        constraint = asset_balance.mint == fixture.mint @ shared::InvalidAssetBalance)]
    pub asset_balance: Account<'info, AssetBalance>,
}

/// Refunds the pending entry to its original balance. Once kickoff has passed,
/// anyone may trigger it, including the indexer on behalf of an offline player.
pub fn handle_refund_game_day_entry(ctx: Context<RefundGameDayEntry>) -> Result<()> {
    require!(
        ctx.accounts.caller.key() == ctx.accounts.owner.key()
            || Clock::get()?.unix_timestamp >= ctx.accounts.fixture.kickoff,
        OutcomiaError::GameDayRefundRequiresOwner
    );
    let stake = ctx.accounts.entry.tier.stake_atoms();
    let cash = &mut ctx.accounts.asset_balance;
    cash.locked = cash
        .locked
        .checked_sub(stake)
        .ok_or(balance::LockedBalanceUnderflow)?;
    cash.free = cash
        .free
        .checked_add(stake)
        .ok_or(balance::FreeBalanceOverflow)?;
    Ok(())
}
