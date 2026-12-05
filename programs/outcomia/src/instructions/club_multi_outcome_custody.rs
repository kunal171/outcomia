//! Complete sets and redemption on club multi-outcome markets (#68, MC3).
//!
//! The logic is the public multi-outcome logic (`complete_set_body!`,
//! `redeem_body!`) over club accounts. Splitting is an entry, so a
//! members-only market needs current membership; merging and redeeming are
//! exits and never do, so former members can always leave with their funds.

use anchor_lang::prelude::*;
use anchor_spl::token::{self, Mint, Token, TokenAccount, TransferChecked};

use super::{
    club_markets::require_club_access,
    multi_outcome_custody::{complete_set_body, custody_transfer, redeem_body},
};
use crate::{
    constants::*,
    errors::{balance, club, multi_outcome as multi, prediction, shared},
    events::MultiOutcomeCompleteSetEvent,
    multi_outcome::{
        complete_set_collateral, reserve_liability, validate_quantities, MultiOutcomeEconomics,
    },
    state::*,
};

#[derive(Accounts)]
pub struct ClubMultiOutcomeCustody<'info> {
    pub owner: Signer<'info>,
    #[account(mut, seeds = [CLUB_MULTI_OUTCOME_MARKET_SEED, market.market_id.as_ref()], bump = market.bump)]
    pub market: Box<Account<'info, MultiOutcomeMarket>>,
    #[account(seeds = [CLUB_MARKET_SEED, market.key().as_ref()], bump = club_market.bump,
        has_one = market @ club::InvalidClubMarket)]
    pub club_market: Box<Account<'info, ClubMarket>>,
    /// The owner's membership; needed only to split in members-only markets.
    pub member: Option<Box<Account<'info, ClubMember>>>,
    #[account(mut, seeds = [MULTI_OUTCOME_POSITION_SEED, market.key().as_ref(), owner.key().as_ref()], bump = position.bump,
        has_one = owner @ multi::InvalidMultiOutcomePosition, has_one = market @ multi::InvalidMultiOutcomePosition)]
    pub position: Account<'info, MultiOutcomePosition>,
    #[account(address = market.collateral_mint)]
    pub mint: Account<'info, Mint>,
    #[account(mut, seeds = [ASSET_BALANCE_SEED, owner.key().as_ref(), mint.key().as_ref()], bump = asset_balance.bump,
        has_one = owner @ shared::InvalidAssetBalance, has_one = mint @ shared::InvalidAssetBalance)]
    pub asset_balance: Account<'info, AssetBalance>,
    /// CHECK: Canonical global mint-specific custody signer.
    #[account(seeds = [ASSET_AUTHORITY_SEED, mint.key().as_ref()], bump)]
    pub asset_authority: UncheckedAccount<'info>,
    #[account(mut, seeds = [ASSET_VAULT_SEED, mint.key().as_ref()], bump,
        token::mint = mint, token::authority = asset_authority)]
    pub asset_vault: Account<'info, TokenAccount>,
    /// CHECK: Canonical market-specific reserve signer; cannot sign for another market.
    #[account(seeds = [VAULT_AUTHORITY_SEED, market.key().as_ref()], bump)]
    pub market_authority: UncheckedAccount<'info>,
    #[account(mut, address = market.collateral_vault,
        seeds = [VAULT_SEED, market.key().as_ref(), mint.key().as_ref()], bump,
        token::mint = mint, token::authority = market_authority)]
    pub market_vault: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
}

/// Splits collateral into a complete set, or merges one back.
///
/// # Errors
/// Splitting in a members-only market without membership, plus every public
/// complete-set error.
pub fn handle_club_multi_outcome_complete_set(
    ctx: Context<ClubMultiOutcomeCustody>,
    quantity: u64,
    split: bool,
) -> Result<()> {
    if split {
        require_club_access(
            &ctx.accounts.club_market,
            ctx.accounts.member.as_deref().map(|m| &**m),
            ctx.accounts.owner.key(),
        )?;
    }
    complete_set_body!(ctx, quantity, split)
}

/// Redeems contracts of a resolved club market; membership is never needed.
///
/// # Errors
/// Every public redemption error.
pub fn handle_redeem_club_multi_outcome(
    ctx: Context<ClubMultiOutcomeCustody>,
    quantities: [u64; MULTI_OUTCOME_CAPACITY],
) -> Result<()> {
    redeem_body!(ctx, quantities)
}
