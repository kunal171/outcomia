//! Two-step handover of the super admin role.
//!
//! The super admin proposes a wallet; the role moves only when that wallet
//! signs `accept_super_admin`, so a typo can't hand the protocol to a key no
//! one holds. The proposal can be replaced or cancelled until it is accepted.
use crate::{
    constants::PROTOCOL_CONFIG_SEED,
    errors::admin,
    events::{
        SuperAdminTransferCancelledEvent, SuperAdminTransferProposedEvent,
        SuperAdminTransferredEvent,
    },
    state::ProtocolConfig,
};
use anchor_lang::prelude::*;

pub const SUPER_ADMIN_TRANSFER_SEED: &[u8] = b"super_admin_transfer";

/// The pending handover: ["super_admin_transfer"].
#[account]
#[derive(InitSpace)]
pub struct SuperAdminTransfer {
    /// The super admin who proposed it; gets the rent back when it closes.
    pub proposer: Pubkey,
    pub new_super_admin: Pubkey,
    pub bump: u8,
}

#[derive(Accounts)]
pub struct ProposeSuperAdmin<'info> {
    #[account(mut)]
    pub super_admin: Signer<'info>,
    #[account(seeds = [PROTOCOL_CONFIG_SEED], bump = protocol_config.bump,
        has_one = super_admin @ admin::UnauthorizedSuperAdmin)]
    pub protocol_config: Account<'info, ProtocolConfig>,
    #[account(init_if_needed, payer = super_admin, space = 8 + SuperAdminTransfer::INIT_SPACE,
        seeds = [SUPER_ADMIN_TRANSFER_SEED], bump)]
    pub transfer: Account<'info, SuperAdminTransfer>,
    pub system_program: Program<'info, System>,
}

/// Proposes `new_super_admin`, replacing any earlier proposal.
///
/// # Errors
/// A signer other than the super admin, or a default or unchanged key.
pub fn handle_propose_super_admin(
    ctx: Context<ProposeSuperAdmin>,
    new_super_admin: Pubkey,
) -> Result<()> {
    let super_admin = ctx.accounts.super_admin.key();
    require!(
        new_super_admin != Pubkey::default() && new_super_admin != super_admin,
        admin::InvalidAdmin
    );
    ctx.accounts.transfer.set_inner(SuperAdminTransfer {
        proposer: super_admin,
        new_super_admin,
        bump: ctx.bumps.transfer,
    });
    emit!(SuperAdminTransferProposedEvent {
        protocol_config: ctx.accounts.protocol_config.key(),
        super_admin,
        new_super_admin,
    });
    Ok(())
}

#[derive(Accounts)]
pub struct CancelSuperAdminTransfer<'info> {
    #[account(mut)]
    pub super_admin: Signer<'info>,
    #[account(seeds = [PROTOCOL_CONFIG_SEED], bump = protocol_config.bump,
        has_one = super_admin @ admin::UnauthorizedSuperAdmin)]
    pub protocol_config: Account<'info, ProtocolConfig>,
    #[account(mut, close = super_admin, seeds = [SUPER_ADMIN_TRANSFER_SEED],
        bump = transfer.bump)]
    pub transfer: Account<'info, SuperAdminTransfer>,
}

/// Cancels the pending proposal.
pub fn handle_cancel_super_admin_transfer(ctx: Context<CancelSuperAdminTransfer>) -> Result<()> {
    emit!(SuperAdminTransferCancelledEvent {
        protocol_config: ctx.accounts.protocol_config.key(),
        super_admin: ctx.accounts.super_admin.key(),
        new_super_admin: ctx.accounts.transfer.new_super_admin,
    });
    Ok(())
}

#[derive(Accounts)]
pub struct AcceptSuperAdmin<'info> {
    pub new_super_admin: Signer<'info>,
    #[account(mut, seeds = [PROTOCOL_CONFIG_SEED], bump = protocol_config.bump)]
    pub protocol_config: Account<'info, ProtocolConfig>,
    #[account(mut, close = proposer, seeds = [SUPER_ADMIN_TRANSFER_SEED],
        bump = transfer.bump, has_one = proposer @ admin::UnauthorizedSuperAdmin,
        constraint = transfer.new_super_admin == new_super_admin.key()
            @ admin::NotProposedSuperAdmin)]
    pub transfer: Account<'info, SuperAdminTransfer>,
    /// CHECK: receives the proposal's rent; bound by `has_one` above.
    #[account(mut)]
    pub proposer: UncheckedAccount<'info>,
}

/// The proposed wallet takes the super admin role.
///
/// Admin records don't change: the old super admin keeps theirs until the new
/// one disables it, and the new one adds their own if they need one.
///
/// # Errors
/// A signer other than the proposed wallet; no pending proposal.
pub fn handle_accept_super_admin(ctx: Context<AcceptSuperAdmin>) -> Result<()> {
    let config = &mut ctx.accounts.protocol_config;
    let previous_super_admin = config.super_admin;
    config.super_admin = ctx.accounts.new_super_admin.key();
    emit!(SuperAdminTransferredEvent {
        protocol_config: config.key(),
        previous_super_admin,
        new_super_admin: config.super_admin,
    });
    Ok(())
}
