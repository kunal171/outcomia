//! Sweeping earned trading fees to the one protocol treasury.
//!
//! Fees stay with the book that earned them. A sweep moves a book's whole
//! earned balance out of the global asset vault into a token account owned by
//! the protocol treasury (`DisputeConfig::treasury`, set by the super admin).
//! The destination can't be anything else, so anyone may sweep: an admin, the
//! settlement runner, or whoever finalizes a market. Traders' balances and
//! the club's fee share are never touched.

use anchor_lang::prelude::*;
use anchor_spl::token::{self, Mint, Token, TokenAccount, TransferChecked};

use crate::{
    constants::*,
    errors::{balance, multi_outcome as multi},
    events::FeesSweptEvent,
    state::*,
};

/// Moves the whole `accrued` balance to `destination`; returns the amount.
#[allow(clippy::too_many_arguments)]
pub(crate) fn sweep<'info>(
    accrued: &mut u64,
    mint: &Account<'info, Mint>,
    destination: AccountInfo<'info>,
    vault_authority: AccountInfo<'info>,
    vault_authority_bump: u8,
    asset_vault: AccountInfo<'info>,
    token_program: Pubkey,
) -> Result<u64> {
    let amount = *accrued;
    require!(amount > 0, balance::InvalidWithdrawalAmount);
    let mint_key = mint.key();
    let bump = [vault_authority_bump];
    let seeds: &[&[u8]] = &[ASSET_AUTHORITY_SEED, mint_key.as_ref(), &bump];
    token::transfer_checked(
        CpiContext::new_with_signer(
            token_program,
            TransferChecked {
                from: asset_vault,
                mint: mint.to_account_info(),
                to: destination,
                authority: vault_authority,
            },
            &[seeds],
        ),
        amount,
        mint.decimals,
    )?;
    *accrued = 0;
    Ok(amount)
}

/// A shared-layout book: a public binary or spot book, or a club book. Only
/// the program creates these accounts, and each book's fees are its own.
#[derive(Accounts)]
pub struct SweepBookFees<'info> {
    #[account(seeds = [DISPUTE_CONFIG_SEED], bump = dispute_config.bump)]
    pub dispute_config: Box<Account<'info, DisputeConfig>>,
    #[account(mut)]
    pub book: Box<Account<'info, SharedBook>>,
    #[account(address = book.quote_mint)]
    pub mint: Box<Account<'info, Mint>>,
    /// Must belong to the protocol treasury.
    #[account(mut, token::mint = mint, token::authority = dispute_config.treasury)]
    pub destination: Box<Account<'info, TokenAccount>>,
    /// CHECK: Mint-specific global vault authority.
    #[account(seeds = [ASSET_AUTHORITY_SEED, mint.key().as_ref()], bump)]
    pub vault_authority: UncheckedAccount<'info>,
    #[account(mut, seeds = [ASSET_VAULT_SEED, mint.key().as_ref()], bump,
        token::mint = mint, token::authority = vault_authority)]
    pub asset_vault: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
}

/// Sweeps a shared-layout book's earned fees to the treasury. Anyone may call.
///
/// # Errors
/// No fees to sweep, a destination the treasury doesn't own, or wrong custody.
pub fn handle_sweep_book_fees(ctx: Context<SweepBookFees>) -> Result<()> {
    let a = &mut *ctx.accounts;
    let amount = sweep(
        &mut a.book.accrued_quote_fees,
        &a.mint,
        a.destination.to_account_info(),
        a.vault_authority.to_account_info(),
        ctx.bumps.vault_authority,
        a.asset_vault.to_account_info(),
        a.token_program.key(),
    )?;
    emit!(FeesSweptEvent {
        book: a.book.key(),
        market: a.book.market,
        mint: a.mint.key(),
        amount,
        treasury: a.dispute_config.treasury,
        destination: a.destination.key(),
    });
    Ok(())
}

/// A multi-outcome book, public or club: both use the book seed under their
/// market's address.
#[derive(Accounts)]
pub struct SweepMultiOutcomeFees<'info> {
    #[account(seeds = [DISPUTE_CONFIG_SEED], bump = dispute_config.bump)]
    pub dispute_config: Box<Account<'info, DisputeConfig>>,
    pub market: Box<Account<'info, MultiOutcomeMarket>>,
    #[account(mut, seeds = [MULTI_OUTCOME_BOOK_SEED, market.key().as_ref()], bump = book.bump,
        has_one = market @ multi::InvalidMultiOutcomeBook)]
    pub book: Box<Account<'info, MultiOutcomeBook>>,
    #[account(address = market.collateral_mint)]
    pub mint: Box<Account<'info, Mint>>,
    /// Must belong to the protocol treasury.
    #[account(mut, token::mint = mint, token::authority = dispute_config.treasury)]
    pub destination: Box<Account<'info, TokenAccount>>,
    /// CHECK: Mint-specific global vault authority.
    #[account(seeds = [ASSET_AUTHORITY_SEED, mint.key().as_ref()], bump)]
    pub vault_authority: UncheckedAccount<'info>,
    #[account(mut, seeds = [ASSET_VAULT_SEED, mint.key().as_ref()], bump,
        token::mint = mint, token::authority = vault_authority)]
    pub asset_vault: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
}

/// Sweeps a multi-outcome book's earned fees to the treasury. Anyone may call.
///
/// # Errors
/// No fees to sweep, a destination the treasury doesn't own, or wrong custody.
pub fn handle_sweep_multi_outcome_fees(ctx: Context<SweepMultiOutcomeFees>) -> Result<()> {
    let a = &mut *ctx.accounts;
    let amount = sweep(
        &mut a.book.accrued_collateral_fees,
        &a.mint,
        a.destination.to_account_info(),
        a.vault_authority.to_account_info(),
        ctx.bumps.vault_authority,
        a.asset_vault.to_account_info(),
        a.token_program.key(),
    )?;
    emit!(FeesSweptEvent {
        book: a.book.key(),
        market: a.market.key(),
        mint: a.mint.key(),
        amount,
        treasury: a.dispute_config.treasury,
        destination: a.destination.key(),
    });
    Ok(())
}
