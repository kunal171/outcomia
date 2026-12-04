//! The super admin's list of tokens club markets may use as collateral.
//!
//! Club creators pick from this list, and a club market's token label comes
//! from it, so a worthless token can't be labelled as a known one.
use crate::{
    constants::{MARKET_SYMBOL_MAX_LENGTH, PROTOCOL_CONFIG_SEED},
    errors::{admin, metadata},
    events::CollateralMintSetEvent,
    state::ProtocolConfig,
};
use anchor_lang::prelude::*;
use anchor_spl::token::Mint;

pub const COLLATERAL_MINT_SEED: &[u8] = b"collateral_mint";

/// One allowed collateral token: ["collateral_mint", mint].
#[account]
#[derive(InitSpace)]
pub struct CollateralMint {
    pub mint: Pubkey,
    /// The label every new club market on this token shows.
    #[max_len(MARKET_SYMBOL_MAX_LENGTH)]
    pub symbol: String,
    /// Off: no new club market may use the token. Existing markets are not affected.
    pub enabled: bool,
    pub bump: u8,
}

#[derive(Accounts)]
pub struct SetCollateralMint<'info> {
    #[account(mut)]
    pub super_admin: Signer<'info>,
    #[account(seeds = [PROTOCOL_CONFIG_SEED], bump = protocol_config.bump,
        has_one = super_admin @ admin::UnauthorizedSuperAdmin)]
    pub protocol_config: Account<'info, ProtocolConfig>,
    pub mint: Account<'info, Mint>,
    #[account(init_if_needed, payer = super_admin, space = 8 + CollateralMint::INIT_SPACE,
        seeds = [COLLATERAL_MINT_SEED, mint.key().as_ref()], bump)]
    pub entry: Account<'info, CollateralMint>,
    pub system_program: Program<'info, System>,
}

/// Adds a token to the list, or changes its label or whether it is allowed.
///
/// # Errors
/// A signer other than the super admin, or a symbol that isn't 1–16 letters,
/// digits, '.', '-' or '_'.
pub fn handle_set_collateral_mint(
    ctx: Context<SetCollateralMint>,
    symbol: String,
    enabled: bool,
) -> Result<()> {
    require!(
        super::market_metadata::valid_symbol(&symbol),
        metadata::InvalidMarketSymbol
    );
    let mint = ctx.accounts.mint.key();
    ctx.accounts.entry.set_inner(CollateralMint {
        mint,
        symbol: symbol.clone(),
        enabled,
        bump: ctx.bumps.entry,
    });
    emit!(CollateralMintSetEvent {
        mint,
        symbol,
        enabled,
        super_admin: ctx.accounts.super_admin.key(),
    });
    Ok(())
}
