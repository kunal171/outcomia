//! Direct challenges: a creator stakes one side of a public binary market and
//! one invited key may take the other side. Nothing touches the order book.
//!
//! Creating moves the stake from free to locked in the creator's ledger; no
//! tokens move. Accepting debits the acceptor's free cash and the creator's
//! lock, moves `quantity × payout` from the global vault into the market's
//! reserve, and mints the pair: the creator's side to the creator, the other
//! side to the acceptor. Cancelling unlocks the stake. Both close the account,
//! so a challenge pays out at most once. No fee is charged.
use crate::{
    constants::*,
    errors::{balance, challenge, prediction, shared},
    state::*,
};
use anchor_lang::prelude::*;
use anchor_spl::token::{self, Mint, Token, TokenAccount, TransferChecked};

/// Whether the market still accepts new claims.
fn trading(market: &PredictionMarket) -> Result<bool> {
    Ok(market.status == PredictionStatus::Open && Clock::get()?.unix_timestamp < market.close_ts)
}

#[derive(Accounts)]
#[instruction(challenge_id: u64)]
pub struct CreateChallenge<'info> {
    #[account(mut)]
    pub creator: Signer<'info>,
    #[account(seeds = [PREDICTION_MARKET_SEED, market.market_id.as_ref()], bump = market.bump)]
    pub market: Box<Account<'info, PredictionMarket>>,
    /// Must exist so the creator can receive contracts on accept.
    #[account(seeds = [PREDICTION_POSITION_SEED, market.key().as_ref(), creator.key().as_ref()],
        bump = creator_position.bump,
        constraint = creator_position.owner == creator.key() @ prediction::PredictionPositionOwnerMismatch,
        constraint = creator_position.market == market.key() @ prediction::PredictionPositionMarketMismatch)]
    pub creator_position: Box<Account<'info, PredictionPosition>>,
    #[account(address = market.collateral_mint)]
    pub mint: Box<Account<'info, Mint>>,
    #[account(mut, seeds = [ASSET_BALANCE_SEED, creator.key().as_ref(), mint.key().as_ref()],
        bump = creator_balance.bump,
        constraint = creator_balance.owner == creator.key() @ shared::InvalidAssetBalance,
        constraint = creator_balance.mint == mint.key() @ shared::InvalidAssetBalance)]
    pub creator_balance: Box<Account<'info, AssetBalance>>,
    #[account(init, payer = creator, space = 8 + Challenge::INIT_SPACE,
        seeds = [CHALLENGE_SEED, market.key().as_ref(), creator.key().as_ref(), &challenge_id.to_le_bytes()],
        bump)]
    pub challenge: Box<Account<'info, Challenge>>,
    pub system_program: Program<'info, System>,
}

/// Locks the creator's stake for one invited key.
/// # Inputs
/// Caller-chosen ID, the creator's side, price per contract in atoms, whole
/// contracts and the only key allowed to accept.
/// # Errors
/// Market not trading, price not strictly between zero and the payout or off
/// the tick, zero quantity, the creator or the default key as invitee,
/// overflow, or too little free cash.
/// # Returns
/// YES at 600,000 × 10 with payout 1,000,000: 6,000,000 moves from free to locked.
pub fn handle_create_challenge(
    ctx: Context<CreateChallenge>,
    challenge_id: u64,
    outcome: PredictionOutcome,
    price: u64,
    quantity: u64,
    invitee: Pubkey,
) -> Result<()> {
    let m = &ctx.accounts.market;
    require!(trading(m)?, challenge::ChallengeUnavailable);
    let creator = ctx.accounts.creator.key();
    require!(
        price > 0
            && price < m.payout_per_contract
            && m.price_tick > 0
            && price.is_multiple_of(m.price_tick)
            && quantity > 0
            && invitee != creator
            && invitee != Pubkey::default(),
        challenge::InvalidChallengeTerms
    );
    let stake = price
        .checked_mul(quantity)
        .ok_or(prediction::PredictionAccountingOverflow)?;
    quantity
        .checked_mul(m.payout_per_contract)
        .ok_or(prediction::PredictionAccountingOverflow)?;
    let b = &mut ctx.accounts.creator_balance;
    b.free = b
        .free
        .checked_sub(stake)
        .ok_or(balance::InsufficientFreeBalance)?;
    b.locked = b
        .locked
        .checked_add(stake)
        .ok_or(balance::LockedBalanceOverflow)?;
    ctx.accounts.challenge.set_inner(Challenge {
        market: m.key(),
        creator,
        challenge_id,
        invitee,
        outcome,
        price,
        quantity,
        stake,
        created_at: Clock::get()?.unix_timestamp,
        bump: ctx.bumps.challenge,
    });
    Ok(())
}

#[derive(Accounts)]
pub struct AcceptChallenge<'info> {
    /// Pays the other side and receives its contracts.
    pub acceptor: Signer<'info>,
    /// The invited key. The same wallet as `acceptor` when a wallet was
    /// invited; a one-time key from the link otherwise.
    pub invite: Signer<'info>,
    /// CHECK: Receives the challenge rent; must be its creator.
    #[account(mut, address = challenge.creator)]
    pub creator: UncheckedAccount<'info>,
    #[account(mut, seeds = [PREDICTION_MARKET_SEED, market.market_id.as_ref()], bump = market.bump)]
    pub market: Box<Account<'info, PredictionMarket>>,
    #[account(mut, close = creator, has_one = market,
        seeds = [CHALLENGE_SEED, market.key().as_ref(), challenge.creator.as_ref(), &challenge.challenge_id.to_le_bytes()],
        bump = challenge.bump)]
    pub challenge: Box<Account<'info, Challenge>>,
    #[account(mut, seeds = [PREDICTION_POSITION_SEED, market.key().as_ref(), challenge.creator.as_ref()],
        bump = creator_position.bump)]
    pub creator_position: Box<Account<'info, PredictionPosition>>,
    #[account(mut, seeds = [ASSET_BALANCE_SEED, challenge.creator.as_ref(), mint.key().as_ref()],
        bump = creator_balance.bump)]
    pub creator_balance: Box<Account<'info, AssetBalance>>,
    #[account(mut, seeds = [PREDICTION_POSITION_SEED, market.key().as_ref(), acceptor.key().as_ref()],
        bump = acceptor_position.bump,
        constraint = acceptor_position.owner == acceptor.key() @ prediction::PredictionPositionOwnerMismatch,
        constraint = acceptor_position.market == market.key() @ prediction::PredictionPositionMarketMismatch)]
    pub acceptor_position: Box<Account<'info, PredictionPosition>>,
    #[account(mut, seeds = [ASSET_BALANCE_SEED, acceptor.key().as_ref(), mint.key().as_ref()],
        bump = acceptor_balance.bump,
        constraint = acceptor_balance.owner == acceptor.key() @ shared::InvalidAssetBalance,
        constraint = acceptor_balance.mint == mint.key() @ shared::InvalidAssetBalance)]
    pub acceptor_balance: Box<Account<'info, AssetBalance>>,
    #[account(address = market.collateral_mint)]
    pub mint: Box<Account<'info, Mint>>,
    /// CHECK: Canonical mint-specific global authority.
    #[account(seeds = [ASSET_AUTHORITY_SEED, mint.key().as_ref()], bump)]
    pub asset_authority: UncheckedAccount<'info>,
    #[account(mut, seeds = [ASSET_VAULT_SEED, mint.key().as_ref()], bump,
        token::mint = mint, token::authority = asset_authority)]
    pub asset_vault: Box<Account<'info, TokenAccount>>,
    #[account(mut, address = market.collateral_vault,
        seeds = [VAULT_SEED, market.key().as_ref(), mint.key().as_ref()], bump)]
    pub market_vault: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
}

/// Takes the other side of a challenge and mints both positions.
/// # Inputs
/// The acceptor, the invited key's signature and both parties' accounts.
/// # Errors
/// Market not trading, wrong invite signer, the creator accepting, too little
/// free cash, accounting overflow or a failed token transfer.
/// # Returns
/// YES at 600,000 × 10: creator lock −6,000,000, acceptor free −4,000,000,
/// reserve +10,000,000, creator YES +10, acceptor NO +10.
pub fn handle_accept_challenge(mut ctx: Context<AcceptChallenge>) -> Result<()> {
    let a = &mut ctx.accounts;
    require!(trading(&a.market)?, challenge::ChallengeUnavailable);
    require_keys_eq!(
        a.invite.key(),
        a.challenge.invitee,
        challenge::ChallengeInviteMismatch
    );
    require_keys_neq!(
        a.acceptor.key(),
        a.challenge.creator,
        challenge::ChallengeSelfAccept
    );
    let c = &a.challenge;
    let amount = c
        .quantity
        .checked_mul(a.market.payout_per_contract)
        .ok_or(prediction::PredictionAccountingOverflow)?;
    let taker = amount
        .checked_sub(c.stake)
        .ok_or(prediction::PredictionAccountingOverflow)?;
    let (quantity, stake, outcome) = (c.quantity, c.stake, c.outcome);

    let mint = a.mint.key();
    let bump = [ctx.bumps.asset_authority];
    let seeds: &[&[u8]] = &[ASSET_AUTHORITY_SEED, mint.as_ref(), &bump];
    token::transfer_checked(
        CpiContext::new_with_signer(
            a.token_program.key(),
            TransferChecked {
                from: a.asset_vault.to_account_info(),
                mint: a.mint.to_account_info(),
                to: a.market_vault.to_account_info(),
                authority: a.asset_authority.to_account_info(),
            },
            &[seeds],
        ),
        amount,
        a.mint.decimals,
    )?;

    a.creator_balance.locked = a
        .creator_balance
        .locked
        .checked_sub(stake)
        .ok_or(balance::LockedBalanceUnderflow)?;
    a.acceptor_balance.free = a
        .acceptor_balance
        .free
        .checked_sub(taker)
        .ok_or(balance::InsufficientFreeBalance)?;
    let m = &mut a.market;
    m.yes_supply = m
        .yes_supply
        .checked_add(quantity)
        .ok_or(prediction::PredictionAccountingOverflow)?;
    m.no_supply = m
        .no_supply
        .checked_add(quantity)
        .ok_or(prediction::PredictionAccountingOverflow)?;
    m.backing_reserve = m
        .backing_reserve
        .checked_add(amount)
        .ok_or(prediction::PredictionAccountingOverflow)?;
    let (yes, no) = match outcome {
        PredictionOutcome::Yes => (&mut a.creator_position, &mut a.acceptor_position),
        PredictionOutcome::No => (&mut a.acceptor_position, &mut a.creator_position),
    };
    yes.yes_free = yes
        .yes_free
        .checked_add(quantity)
        .ok_or(prediction::PredictionAccountingOverflow)?;
    no.no_free = no
        .no_free
        .checked_add(quantity)
        .ok_or(prediction::PredictionAccountingOverflow)?;
    Ok(())
}

#[derive(Accounts)]
pub struct CancelChallenge<'info> {
    pub signer: Signer<'info>,
    /// CHECK: Receives the rent; must be the challenge's creator.
    #[account(mut, address = challenge.creator)]
    pub creator: UncheckedAccount<'info>,
    #[account(seeds = [PREDICTION_MARKET_SEED, market.market_id.as_ref()], bump = market.bump)]
    pub market: Box<Account<'info, PredictionMarket>>,
    #[account(mut, close = creator, has_one = market,
        seeds = [CHALLENGE_SEED, market.key().as_ref(), challenge.creator.as_ref(), &challenge.challenge_id.to_le_bytes()],
        bump = challenge.bump)]
    pub challenge: Box<Account<'info, Challenge>>,
    #[account(address = market.collateral_mint)]
    pub mint: Box<Account<'info, Mint>>,
    #[account(mut, seeds = [ASSET_BALANCE_SEED, challenge.creator.as_ref(), mint.key().as_ref()],
        bump = creator_balance.bump)]
    pub creator_balance: Box<Account<'info, AssetBalance>>,
}

/// Returns the stake to the creator's free cash and closes the challenge.
/// # Inputs
/// The creator at any time, or anyone once the market stops trading.
/// # Errors
/// Another signer while the market still trades, or a lock underflow.
/// # Returns
/// The full stake moves from locked back to free; rent goes to the creator.
pub fn handle_cancel_challenge(mut ctx: Context<CancelChallenge>) -> Result<()> {
    let a = &mut ctx.accounts;
    require!(
        a.signer.key() == a.challenge.creator || !trading(&a.market)?,
        challenge::ChallengeStillOpen
    );
    let stake = a.challenge.stake;
    let b = &mut a.creator_balance;
    b.locked = b
        .locked
        .checked_sub(stake)
        .ok_or(balance::LockedBalanceUnderflow)?;
    b.free = b
        .free
        .checked_add(stake)
        .ok_or(balance::FreeBalanceOverflow)?;
    Ok(())
}
