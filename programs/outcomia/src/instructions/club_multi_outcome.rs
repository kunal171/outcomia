//! Multi-outcome markets in the club namespace (#68, MC1): staging terms,
//! creation, opening, closing, the book and positions.
//!
//! Club multi-outcome markets live at ["club_multi_market", market_id]. Every
//! public multi-outcome instruction derives the public seed, so none of them
//! can reach a club market, its book or its positions; club instructions do
//! the club checks and reuse the public market, terms and book logic. A club
//! market is bound to its club by the same ["club_market", market] record as
//! binary club markets.
//!
//! As with binary club markets there is no fallback resolver (club admins
//! resolve), creation needs the club's deposit and counts toward its live
//! markets, and the collateral must be on the protocol's list.

use anchor_lang::prelude::*;
use anchor_spl::token::{Mint, Token, TokenAccount};
use pyth_solana_receiver_sdk::price_update::PriceUpdateV2;

use super::{
    collateral_mints::{CollateralMint, COLLATERAL_MINT_SEED},
    multi_outcome_market::{check_new_market, new_market, new_metadata},
    multi_outcome_staging::{append, staged_terms, MultiOutcomeTermsBuffer, MULTI_TERMS_SEED},
};
use crate::{
    constants::*,
    errors::{club, multi_outcome as multi, prediction},
    events::*,
    state::*,
};

/// A member allowed to create markets in `club`: an admin, or any member when
/// the club's policy allows it.
fn may_create(club: &Club, member: &ClubMember) -> bool {
    member.role == ClubRole::Admin || club.market_policy == ClubMarketPolicy::AnyMember
}

#[derive(Accounts)]
#[instruction(market_id: [u8; 32])]
pub struct WriteClubMultiOutcomeTerms<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,
    pub club: Box<Account<'info, Club>>,
    /// Only members who may create club markets stage terms, so nobody else
    /// can fill the program with cheap buffers.
    #[account(seeds = [CLUB_MEMBER_SEED, club.key().as_ref(), authority.key().as_ref()],
        bump = member.bump,
        constraint = may_create(&club, &member) @ club::UnauthorizedClubAdmin)]
    pub member: Box<Account<'info, ClubMember>>,
    #[account(init_if_needed, payer = authority, space = 8 + MultiOutcomeTermsBuffer::INIT_SPACE,
        seeds = [MULTI_TERMS_SEED, authority.key().as_ref(), market_id.as_ref()], bump)]
    pub buffer: Account<'info, MultiOutcomeTermsBuffer>,
    pub system_program: Program<'info, System>,
}

/// Appends a chunk of a club market's terms. The owner closes the buffer with
/// `close_multi_outcome_terms` after creation.
pub fn handle_write_club_multi_outcome_terms(
    ctx: Context<WriteClubMultiOutcomeTerms>,
    market_id: [u8; 32],
    offset: u32,
    bytes: Vec<u8>,
) -> Result<()> {
    append(
        &mut ctx.accounts.buffer,
        ctx.accounts.authority.key(),
        ctx.bumps.buffer,
        market_id,
        offset,
        bytes,
    )
}

#[derive(Accounts)]
#[instruction(market_id: [u8; 32])]
pub struct CreateClubMultiOutcomeMarket<'info> {
    #[account(mut)]
    pub creator: Signer<'info>,
    #[account(mut)]
    pub club: Box<Account<'info, Club>>,
    #[account(seeds = [CLUB_MEMBER_SEED, club.key().as_ref(), creator.key().as_ref()],
        bump = creator_member.bump,
        constraint = may_create(&club, &creator_member) @ club::UnauthorizedClubAdmin)]
    pub creator_member: Box<Account<'info, ClubMember>>,
    #[account(init, payer = creator, space = 8 + MultiOutcomeMarket::INIT_SPACE,
        seeds = [CLUB_MULTI_OUTCOME_MARKET_SEED, market_id.as_ref()], bump)]
    pub market: Box<Account<'info, MultiOutcomeMarket>>,
    #[account(init, payer = creator, space = 8 + ClubMarket::INIT_SPACE,
        seeds = [CLUB_MARKET_SEED, market.key().as_ref()], bump)]
    pub club_market: Box<Account<'info, ClubMarket>>,
    pub collateral_mint: Box<Account<'info, Mint>>,
    /// The token must be on the protocol's list; its label comes from there.
    #[account(seeds = [COLLATERAL_MINT_SEED, collateral_mint.key().as_ref()], bump = collateral.bump,
        constraint = collateral.enabled @ club::CollateralMintNotAllowed)]
    pub collateral: Box<Account<'info, CollateralMint>>,
    /// CHECK: Stateless signing PDA, scoped to this exact new market.
    #[account(seeds = [VAULT_AUTHORITY_SEED, market.key().as_ref()], bump)]
    pub vault_authority: UncheckedAccount<'info>,
    #[account(init, payer = creator,
        seeds = [VAULT_SEED, market.key().as_ref(), collateral_mint.key().as_ref()], bump,
        token::mint = collateral_mint, token::authority = vault_authority)]
    pub collateral_vault: Box<Account<'info, TokenAccount>>,
    #[account(init, payer = creator, space = 8 + MarketMetadata::INIT_SPACE,
        seeds = [MARKET_METADATA_SEED, market.key().as_ref()], bump)]
    pub market_metadata: Box<Account<'info, MarketMetadata>>,
    #[account(seeds = [CLUB_RULES_CONFIG_SEED], bump = club_rules.bump)]
    pub club_rules: Box<Account<'info, ClubRulesConfig>>,
    /// Fresh Pyth SOL/USD price; required only when the club's deposit is SOL.
    pub price_update: Option<Box<Account<'info, PriceUpdateV2>>>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

/// Creates a Draft multi-outcome market owned by a club, from terms the
/// creator staged (first remaining account) and previewed (`terms_hash`).
///
/// # Errors
/// The creator may not create club markets; the staged terms are missing,
/// changed or invalid; a fallback or another resolver; bad labels or payout;
/// the club's deposit is below its minimum; or the club's market count has not
/// been recorded yet.
/// # Returns
/// A Draft market with its `ClubMarket` binding; the club counts it as live.
pub fn handle_create_club_multi_outcome_market(
    ctx: Context<CreateClubMultiOutcomeMarket>,
    market_id: [u8; 32],
    terms_hash: [u8; 32],
    display_name: String,
    access: ClubMarketAccess,
) -> Result<()> {
    let creator = ctx.accounts.creator.key();
    let terms = staged_terms(ctx.remaining_accounts, creator, market_id, terms_hash)?;
    let collateral_symbol = ctx.accounts.collateral.symbol.clone();
    let economics = check_new_market(
        &terms,
        creator,
        ctx.accounts.collateral_mint.decimals,
        &display_name,
        &collateral_symbol,
        true,
    )?;
    super::club_deposits::require_club_funded(
        &ctx.accounts.club,
        &ctx.accounts.club_rules,
        ctx.accounts.price_update.as_deref().map(|a| &**a),
    )?;
    // An uncounted club's total would stay wrong; the super admin counts it first.
    require!(
        ctx.accounts.club.live_markets_ready,
        club::ClubMarketCountNotSet
    );
    let club = &mut ctx.accounts.club;
    club.live_markets = club
        .live_markets
        .checked_add(1)
        .ok_or(club::ClubCounterMismatch)?;

    let market = ctx.accounts.market.key();
    ctx.accounts.market.set_inner(new_market(
        market_id,
        creator,
        ctx.accounts.collateral_mint.key(),
        ctx.accounts.collateral_vault.key(),
        ctx.accounts.market_metadata.key(),
        terms,
        ctx.bumps.market,
    ));
    ctx.accounts.club_market.set_inner(ClubMarket {
        club: ctx.accounts.club.key(),
        market,
        access,
        creator,
        accrued_club_fees: 0,
        bump: ctx.bumps.club_market,
    });
    ctx.accounts.market_metadata.set_inner(new_metadata(
        market,
        display_name,
        collateral_symbol,
        ctx.bumps.market_metadata,
    ));
    emit!(MultiOutcomeMarketInitializedEvent {
        market,
        authority: creator,
        collateral_mint: ctx.accounts.collateral_mint.key(),
        collateral_vault: ctx.accounts.collateral_vault.key(),
        outcome_count: economics.outcome_count,
        payout_per_contract: economics.payout_per_contract,
        quantity_lot: economics.quantity_lot
    });
    Ok(())
}

/// Opening a draft: the management checks plus the club's deposit.
#[derive(Accounts)]
pub struct OpenClubMultiOutcomeMarket<'info> {
    pub actor: Signer<'info>,
    #[account(seeds = [CLUB_MARKET_SEED, market.key().as_ref()], bump = club_market.bump,
        has_one = market @ club::InvalidClubMarket, has_one = club @ club::InvalidClubMarket)]
    pub club_market: Box<Account<'info, ClubMarket>>,
    #[account(mut, seeds = [CLUB_MULTI_OUTCOME_MARKET_SEED, market.market_id.as_ref()],
        bump = market.bump)]
    pub market: Box<Account<'info, MultiOutcomeMarket>>,
    #[account(seeds = [CLUB_MEMBER_SEED, club_market.club.as_ref(), actor.key().as_ref()],
        bump = actor_member.bump,
        constraint = actor_member.role == ClubRole::Admin
            || actor_member.wallet == club_market.creator @ club::UnauthorizedClubAdmin)]
    pub actor_member: Box<Account<'info, ClubMember>>,
    pub club: Box<Account<'info, Club>>,
    #[account(seeds = [CLUB_RULES_CONFIG_SEED], bump = club_rules.bump)]
    pub club_rules: Box<Account<'info, ClubRulesConfig>>,
    /// Fresh Pyth SOL/USD price; required only when the club's deposit is SOL.
    pub price_update: Option<Box<Account<'info, PriceUpdateV2>>>,
}

/// A club admin, or the market's creator while still a member.
#[derive(Accounts)]
pub struct ManageClubMultiOutcomeMarket<'info> {
    #[account(mut)]
    pub actor: Signer<'info>,
    #[account(seeds = [CLUB_MARKET_SEED, market.key().as_ref()], bump = club_market.bump,
        has_one = market @ club::InvalidClubMarket)]
    pub club_market: Box<Account<'info, ClubMarket>>,
    #[account(mut, seeds = [CLUB_MULTI_OUTCOME_MARKET_SEED, market.market_id.as_ref()],
        bump = market.bump)]
    pub market: Box<Account<'info, MultiOutcomeMarket>>,
    #[account(seeds = [CLUB_MEMBER_SEED, club_market.club.as_ref(), actor.key().as_ref()],
        bump = actor_member.bump,
        constraint = actor_member.role == ClubRole::Admin
            || actor_member.wallet == club_market.creator @ club::UnauthorizedClubAdmin)]
    pub actor_member: Box<Account<'info, ClubMember>>,
}

/// Opens an unexpired draft.
///
/// # Errors
/// Not a club admin or the creator-member, not a Draft, past its close time,
/// or the club's deposit is below its minimum.
pub fn handle_open_club_multi_outcome_market(
    ctx: Context<OpenClubMultiOutcomeMarket>,
) -> Result<()> {
    super::club_deposits::require_club_funded(
        &ctx.accounts.club,
        &ctx.accounts.club_rules,
        ctx.accounts.price_update.as_deref().map(|a| &**a),
    )?;
    let market = &mut ctx.accounts.market;
    require!(
        market.status == PredictionStatus::Draft,
        prediction::PredictionNotDraft
    );
    require!(
        Clock::get()?.unix_timestamp < market.terms.close_ts,
        prediction::PredictionOpeningClosed
    );
    market.status = PredictionStatus::Open;
    emit!(MultiOutcomeMarketStatusEvent {
        market: market.key(),
        authority: ctx.accounts.actor.key(),
        status: PredictionStatus::Open
    });
    Ok(())
}

/// Stops trading early; the published resolution schedule is unchanged.
///
/// # Errors
/// Not a club admin or the creator-member, or the market is not Open.
pub fn handle_close_club_multi_outcome_trading(
    ctx: Context<ManageClubMultiOutcomeMarket>,
) -> Result<()> {
    let market = &mut ctx.accounts.market;
    require!(
        market.status == PredictionStatus::Open,
        prediction::PredictionOrderUnavailable
    );
    market.status = PredictionStatus::Frozen;
    emit!(MultiOutcomeMarketStatusEvent {
        market: market.key(),
        authority: ctx.accounts.actor.key(),
        status: PredictionStatus::Frozen
    });
    Ok(())
}

#[derive(Accounts)]
pub struct InitializeClubMultiOutcomeBook<'info> {
    #[account(mut)]
    pub actor: Signer<'info>,
    #[account(seeds = [CLUB_MARKET_SEED, market.key().as_ref()], bump = club_market.bump,
        has_one = market @ club::InvalidClubMarket)]
    pub club_market: Box<Account<'info, ClubMarket>>,
    #[account(seeds = [CLUB_MULTI_OUTCOME_MARKET_SEED, market.market_id.as_ref()],
        bump = market.bump)]
    pub market: Box<Account<'info, MultiOutcomeMarket>>,
    #[account(seeds = [CLUB_MEMBER_SEED, club_market.club.as_ref(), actor.key().as_ref()],
        bump = actor_member.bump,
        constraint = actor_member.role == ClubRole::Admin
            || actor_member.wallet == club_market.creator @ club::UnauthorizedClubAdmin)]
    pub actor_member: Box<Account<'info, ClubMember>>,
    /// The book sits at the usual book seed under the club market's address;
    /// public instructions can't use it because they check the market's seed.
    #[account(init, payer = actor, space = 8 + MultiOutcomeBook::INIT_SPACE,
        seeds = [MULTI_OUTCOME_BOOK_SEED, market.key().as_ref()], bump)]
    pub book: Box<Account<'info, MultiOutcomeBook>>,
    pub system_program: Program<'info, System>,
}

/// Creates the club market's empty book. Its authority is the market's
/// creator, like a public market's book.
///
/// # Errors
/// Not a club admin or the creator-member, a book already exists, or the
/// market is not an unexpired Draft or Open market without orders.
pub fn handle_initialize_club_multi_outcome_book(
    ctx: Context<InitializeClubMultiOutcomeBook>,
) -> Result<()> {
    let m = &ctx.accounts.market;
    require!(
        matches!(m.status, PredictionStatus::Draft | PredictionStatus::Open)
            && Clock::get()?.unix_timestamp < m.terms.close_ts
            && m.open_order_count == 0,
        multi::InvalidMultiOutcomeBook
    );
    ctx.accounts.book.set_inner(MultiOutcomeBook {
        market: m.key(),
        authority: m.authority,
        heads: [None; MULTI_OUTCOME_BOOK_SLOTS],
        open_order_count: 0,
        next_order_id: 1,
        accrued_collateral_fees: 0,
        bump: ctx.bumps.book,
    });
    Ok(())
}

#[derive(Accounts)]
pub struct InitializeClubMultiOutcomePosition<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,
    #[account(seeds = [CLUB_MULTI_OUTCOME_MARKET_SEED, market.market_id.as_ref()],
        bump = market.bump)]
    pub market: Box<Account<'info, MultiOutcomeMarket>>,
    #[account(init, payer = owner, space = 8 + MultiOutcomePosition::INIT_SPACE,
        seeds = [MULTI_OUTCOME_POSITION_SEED, market.key().as_ref(), owner.key().as_ref()], bump)]
    pub position: Account<'info, MultiOutcomePosition>,
    pub system_program: Program<'info, System>,
}

/// Creates an empty position in a club market. Anyone may hold one, so former
/// members can always exit.
pub fn handle_initialize_club_multi_outcome_position(
    ctx: Context<InitializeClubMultiOutcomePosition>,
) -> Result<()> {
    ctx.accounts.position.set_inner(MultiOutcomePosition {
        market: ctx.accounts.market.key(),
        owner: ctx.accounts.owner.key(),
        free: [0; MULTI_OUTCOME_CAPACITY],
        locked: [0; MULTI_OUTCOME_CAPACITY],
        bump: ctx.bumps.position,
    });
    emit!(MultiOutcomePositionInitializedEvent {
        market: ctx.accounts.market.key(),
        owner: ctx.accounts.owner.key(),
        position: ctx.accounts.position.key()
    });
    Ok(())
}

/// Checks that `info` is `owner`'s current membership record in `club`.
///
/// # Errors
/// `ClubMembershipRequired` when it is another account, empty, or another
/// club's or wallet's record.
pub(crate) fn require_member(club: Pubkey, info: &AccountInfo, owner: Pubkey) -> Result<()> {
    let (expected, _) = Pubkey::find_program_address(
        &[CLUB_MEMBER_SEED, club.as_ref(), owner.as_ref()],
        &crate::ID,
    );
    require!(
        info.key() == expected && *info.owner == crate::ID && !info.data_is_empty(),
        club::ClubMembershipRequired
    );
    let member = ClubMember::try_deserialize(&mut &info.try_borrow_data()?[..])?;
    require!(
        member.club == club && member.wallet == owner,
        club::ClubMembershipRequired
    );
    Ok(())
}
