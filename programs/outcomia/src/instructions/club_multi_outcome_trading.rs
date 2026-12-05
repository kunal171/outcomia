//! Trading on club multi-outcome books (#68, MC2): placement, cancellation,
//! direct fills and N-way full-set fills.
//!
//! The logic is the public multi-outcome logic (`place_body!`,
//! `cancel_body!`, `match_body!`, `complement_body!`), expanded over club
//! accounts. On top of it, a members-only market admits only current members
//! to place or take, and each fill's maker must still be a member. An order
//! whose owner has left a members-only club can be cancelled by anyone; its
//! funds go back to the owner. Each taker fee is split with the club, as on
//! binary club books.

use anchor_lang::prelude::*;
use anchor_spl::token::{self, Mint, Token, TokenAccount, TransferChecked};

use super::{
    club_markets::require_club_access,
    club_matching::club_share_bps,
    multi_outcome_complement::{complement_body, intern, Leg},
    multi_outcome_match::match_body,
    multi_outcome_orders::{cancel_body, place_body},
};
use crate::{
    constants::*,
    errors::{balance, club, fee, matching, multi_outcome as multi, order, prediction, shared},
    fees::{calculate_taker_fee, split_club_fee},
    multi_outcome::plan_multi_complement,
    multi_outcome_trading as rules,
    shared_trading::asset,
    state::*,
};

/// Moves the club's share of a taker fee from the book to the club.
fn credit_club_fee(
    book: &mut MultiOutcomeBook,
    club_market: &mut ClubMarket,
    fee: u64,
    share_bps: u16,
) -> Result<()> {
    let (club_part, _) = split_club_fee(fee, share_bps)?;
    book.accrued_collateral_fees = book
        .accrued_collateral_fees
        .checked_sub(club_part)
        .ok_or(multi::InvalidMultiOutcomeBook)?;
    club_market.accrued_club_fees = club_market
        .accrued_club_fees
        .checked_add(club_part)
        .ok_or(fee::FeeAccrualOverflow)?;
    Ok(())
}

#[derive(Accounts)]
#[instruction(outcome: OutcomeId, side: OrderSide, price: u64, quantity: u64, order_id: u64)]
pub struct PlaceClubMultiOutcomeOrder<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,
    #[account(mut, seeds = [CLUB_MULTI_OUTCOME_MARKET_SEED, market.market_id.as_ref()], bump = market.bump)]
    pub market: Box<Account<'info, MultiOutcomeMarket>>,
    #[account(seeds = [CLUB_MARKET_SEED, market.key().as_ref()], bump = club_market.bump,
        has_one = market @ club::InvalidClubMarket)]
    pub club_market: Box<Account<'info, ClubMarket>>,
    /// The owner's membership; required in members-only markets.
    pub owner_member: Option<Box<Account<'info, ClubMember>>>,
    #[account(mut, seeds = [MULTI_OUTCOME_BOOK_SEED, market.key().as_ref()], bump = book.bump,
        has_one = market @ multi::InvalidMultiOutcomeBook)]
    pub book: Box<Account<'info, MultiOutcomeBook>>,
    #[account(mut, seeds = [ASSET_BALANCE_SEED, owner.key().as_ref(), market.collateral_mint.as_ref()],
        bump = cash.bump)]
    pub cash: Account<'info, AssetBalance>,
    #[account(mut, seeds = [MULTI_OUTCOME_POSITION_SEED, market.key().as_ref(), owner.key().as_ref()],
        bump = position.bump)]
    pub position: Account<'info, MultiOutcomePosition>,
    #[account(init, payer = owner, space = 8 + MultiOutcomeOrder::INIT_SPACE,
        seeds = [MULTI_OUTCOME_ORDER_SEED, book.key().as_ref(), &order_id.to_le_bytes()], bump)]
    pub order: Account<'info, MultiOutcomeOrder>,
    pub system_program: Program<'info, System>,
    #[account(mut)]
    pub previous: Option<Account<'info, MultiOutcomeOrder>>,
    #[account(mut)]
    pub next: Option<Account<'info, MultiOutcomeOrder>>,
}

/// Rests an order on a club multi-outcome book.
///
/// # Errors
/// A members-only market and the owner isn't a member, plus every public
/// placement error.
pub fn handle_place_club_multi_outcome_order(
    ctx: Context<PlaceClubMultiOutcomeOrder>,
    outcome: OutcomeId,
    side: OrderSide,
    price: u64,
    quantity: u64,
    order_id: u64,
) -> Result<()> {
    let owner = ctx.accounts.owner.key();
    require_club_access(
        &ctx.accounts.club_market,
        ctx.accounts.owner_member.as_deref().map(|m| &**m),
        owner,
    )?;
    place_body!(ctx, owner, outcome, side, price, quantity, order_id)
}

#[derive(Accounts)]
pub struct CancelClubMultiOutcomeOrder<'info> {
    /// The order's owner, or anyone once the owner has left a members-only club market.
    pub canceller: Signer<'info>,
    #[account(mut, seeds = [CLUB_MULTI_OUTCOME_MARKET_SEED, market.market_id.as_ref()], bump = market.bump)]
    pub market: Box<Account<'info, MultiOutcomeMarket>>,
    #[account(seeds = [CLUB_MARKET_SEED, market.key().as_ref()], bump = club_market.bump,
        has_one = market @ club::InvalidClubMarket)]
    pub club_market: Box<Account<'info, ClubMarket>>,
    /// CHECK: The owner's membership PDA; only its emptiness is read.
    #[account(seeds = [CLUB_MEMBER_SEED, club_market.club.as_ref(), order.owner.as_ref()], bump)]
    pub owner_member: UncheckedAccount<'info>,
    #[account(mut, seeds = [MULTI_OUTCOME_BOOK_SEED, market.key().as_ref()], bump = book.bump,
        has_one = market @ multi::InvalidMultiOutcomeBook)]
    pub book: Box<Account<'info, MultiOutcomeBook>>,
    #[account(mut, seeds = [MULTI_OUTCOME_ORDER_SEED, book.key().as_ref(), &order.order_id.to_le_bytes()],
        bump = order.bump, has_one = market @ multi::InvalidMultiOutcomeBook,
        has_one = book @ multi::InvalidMultiOutcomeBook)]
    pub order: Account<'info, MultiOutcomeOrder>,
    /// The owner's balance and position: refunds always go to the owner.
    #[account(mut, seeds = [ASSET_BALANCE_SEED, order.owner.as_ref(), market.collateral_mint.as_ref()],
        bump = cash.bump)]
    pub cash: Account<'info, AssetBalance>,
    #[account(mut, seeds = [MULTI_OUTCOME_POSITION_SEED, market.key().as_ref(), order.owner.as_ref()],
        bump = position.bump)]
    pub position: Account<'info, MultiOutcomePosition>,
    #[account(mut)]
    pub previous: Option<Account<'info, MultiOutcomeOrder>>,
    #[account(mut)]
    pub next: Option<Account<'info, MultiOutcomeOrder>>,
}

/// Cancels an order on a club multi-outcome book. Works after the close.
///
/// # Errors
/// A signer other than the owner when the market is public or the owner is
/// still a member, plus every public cancellation error.
pub fn handle_cancel_club_multi_outcome_order(
    ctx: Context<CancelClubMultiOutcomeOrder>,
) -> Result<()> {
    let owner = ctx.accounts.order.owner;
    if ctx.accounts.canceller.key() != owner {
        require!(
            ctx.accounts.club_market.access == ClubMarketAccess::MembersOnly
                && ctx.accounts.owner_member.data_is_empty(),
            shared::UnauthorizedSharedOrderOwner
        );
    }
    cancel_body!(ctx, owner)
}

#[derive(Accounts)]
pub struct MatchClubMultiOutcomeOrder<'info> {
    pub taker: Signer<'info>,
    #[account(mut, seeds = [CLUB_MULTI_OUTCOME_MARKET_SEED, market.market_id.as_ref()], bump = market.bump)]
    pub market: Box<Account<'info, MultiOutcomeMarket>>,
    #[account(mut, seeds = [CLUB_MARKET_SEED, market.key().as_ref()], bump = club_market.bump,
        has_one = market @ club::InvalidClubMarket)]
    pub club_market: Box<Account<'info, ClubMarket>>,
    /// CHECK: Canonical club fee config; may not exist yet (share zero).
    #[account(seeds = [CLUB_FEE_CONFIG_SEED], bump)]
    pub club_fee_config: UncheckedAccount<'info>,
    pub taker_member: Option<Box<Account<'info, ClubMember>>>,
    pub maker_member: Option<Box<Account<'info, ClubMember>>>,
    #[account(mut, seeds = [MULTI_OUTCOME_BOOK_SEED, market.key().as_ref()], bump = book.bump,
        has_one = market @ multi::InvalidMultiOutcomeBook)]
    pub book: Box<Account<'info, MultiOutcomeBook>>,
    #[account(seeds = [PROTOCOL_CONFIG_SEED], bump = protocol_config.bump)]
    pub protocol_config: Account<'info, ProtocolConfig>,
    #[account(mut, seeds = [MULTI_OUTCOME_ORDER_SEED, book.key().as_ref(), &maker_order.order_id.to_le_bytes()],
        bump = maker_order.bump, has_one = market @ multi::InvalidMultiOutcomeBook,
        has_one = book @ multi::InvalidMultiOutcomeBook)]
    pub maker_order: Account<'info, MultiOutcomeOrder>,
    #[account(mut, seeds = [ASSET_BALANCE_SEED, maker_order.owner.as_ref(), market.collateral_mint.as_ref()],
        bump = maker_cash.bump)]
    pub maker_cash: Account<'info, AssetBalance>,
    #[account(mut, seeds = [MULTI_OUTCOME_POSITION_SEED, market.key().as_ref(), maker_order.owner.as_ref()],
        bump = maker_position.bump)]
    pub maker_position: Account<'info, MultiOutcomePosition>,
    #[account(mut, seeds = [ASSET_BALANCE_SEED, taker.key().as_ref(), market.collateral_mint.as_ref()],
        bump = taker_cash.bump)]
    pub taker_cash: Account<'info, AssetBalance>,
    #[account(mut, seeds = [MULTI_OUTCOME_POSITION_SEED, market.key().as_ref(), taker.key().as_ref()],
        bump = taker_position.bump)]
    pub taker_position: Account<'info, MultiOutcomePosition>,
    #[account(mut)]
    pub next: Option<Account<'info, MultiOutcomeOrder>>,
}

/// Fills the best FIFO maker on a club multi-outcome book.
///
/// # Errors
/// In a members-only market, a taker or maker who isn't a member; plus every
/// public fill error.
pub fn handle_match_club_multi_outcome_order(
    ctx: Context<MatchClubMultiOutcomeOrder>,
    outcome: OutcomeId,
    taker_side: OrderSide,
    limit_price: u64,
    quantity: u64,
    expected_fee_bps: u16,
) -> Result<()> {
    let share_bps = club_share_bps(&ctx.accounts.club_fee_config)?;
    require_club_access(
        &ctx.accounts.club_market,
        ctx.accounts.taker_member.as_deref().map(|m| &**m),
        ctx.accounts.taker.key(),
    )?;
    require_club_access(
        &ctx.accounts.club_market,
        ctx.accounts.maker_member.as_deref().map(|m| &**m),
        ctx.accounts.maker_order.owner,
    )?;
    let fee = match_body!(
        ctx,
        outcome,
        taker_side,
        limit_price,
        quantity,
        expected_fee_bps
    )?;
    let a = &mut *ctx.accounts;
    credit_club_fee(&mut a.book, &mut a.club_market, fee, share_bps)
}

#[derive(Accounts)]
pub struct MatchClubMultiOutcomeComplement<'info> {
    pub taker: Signer<'info>,
    #[account(mut, seeds = [CLUB_MULTI_OUTCOME_MARKET_SEED, market.market_id.as_ref()], bump = market.bump)]
    pub market: Box<Account<'info, MultiOutcomeMarket>>,
    #[account(mut, seeds = [CLUB_MARKET_SEED, market.key().as_ref()], bump = club_market.bump,
        has_one = market @ club::InvalidClubMarket)]
    pub club_market: Box<Account<'info, ClubMarket>>,
    /// CHECK: Canonical club fee config; may not exist yet (share zero).
    #[account(seeds = [CLUB_FEE_CONFIG_SEED], bump)]
    pub club_fee_config: UncheckedAccount<'info>,
    pub taker_member: Option<Box<Account<'info, ClubMember>>>,
    #[account(mut, seeds = [MULTI_OUTCOME_BOOK_SEED, market.key().as_ref()], bump = book.bump,
        has_one = market @ multi::InvalidMultiOutcomeBook)]
    pub book: Box<Account<'info, MultiOutcomeBook>>,
    #[account(seeds = [PROTOCOL_CONFIG_SEED], bump = protocol_config.bump)]
    pub protocol_config: Box<Account<'info, ProtocolConfig>>,
    #[account(mut, seeds = [ASSET_BALANCE_SEED, taker.key().as_ref(), market.collateral_mint.as_ref()],
        bump = taker_cash.bump)]
    pub taker_cash: Box<Account<'info, AssetBalance>>,
    #[account(mut, seeds = [MULTI_OUTCOME_POSITION_SEED, market.key().as_ref(), taker.key().as_ref()],
        bump = taker_position.bump)]
    pub taker_position: Box<Account<'info, MultiOutcomePosition>>,
    #[account(address = market.collateral_mint)]
    pub mint: Box<Account<'info, Mint>>,
    /// CHECK: Stateless PDA that signs for the global asset vault.
    #[account(seeds = [ASSET_AUTHORITY_SEED, mint.key().as_ref()], bump)]
    pub asset_authority: UncheckedAccount<'info>,
    #[account(mut, seeds = [ASSET_VAULT_SEED, mint.key().as_ref()], bump,
        token::mint = mint, token::authority = asset_authority)]
    pub asset_vault: Box<Account<'info, TokenAccount>>,
    /// CHECK: Stateless PDA that signs for the question's reserve vault.
    #[account(seeds = [VAULT_AUTHORITY_SEED, market.key().as_ref()], bump)]
    pub market_authority: UncheckedAccount<'info>,
    #[account(mut, address = market.collateral_vault,
        seeds = [VAULT_SEED, market.key().as_ref(), mint.key().as_ref()], bump,
        token::mint = mint, token::authority = market_authority)]
    pub market_vault: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
}

/// Fills one full set on a club multi-outcome book. Makers are passed as in
/// the public instruction (`[order, next, cash, position]` per other outcome);
/// in a members-only market each maker's membership record follows, in the
/// same order.
///
/// # Errors
/// In a members-only market, a taker or maker who isn't a member; plus every
/// public full-set error.
pub fn handle_match_club_multi_outcome_complement<'info>(
    mut ctx: Context<'info, MatchClubMultiOutcomeComplement<'info>>,
    outcome: OutcomeId,
    taker_side: OrderSide,
    limit_price: u64,
    quantity: u64,
    expected_fee_bps: u16,
) -> Result<()> {
    let share_bps = club_share_bps(&ctx.accounts.club_fee_config)?;
    require_club_access(
        &ctx.accounts.club_market,
        ctx.accounts.taker_member.as_deref().map(|m| &**m),
        ctx.accounts.taker.key(),
    )?;
    let gate = (ctx.accounts.club_market.access == ClubMarketAccess::MembersOnly)
        .then_some(ctx.accounts.club_market.club);
    let fee = complement_body!(
        ctx,
        gate,
        outcome,
        taker_side,
        limit_price,
        quantity,
        expected_fee_bps
    )?;
    let a = &mut *ctx.accounts;
    credit_club_fee(&mut a.book, &mut a.club_market, fee, share_bps)
}
