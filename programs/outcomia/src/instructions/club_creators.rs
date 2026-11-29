//! Club creator grants: who may open clubs.
//!
//! An active protocol admin grants a wallet the right to create clubs and to
//! accept club ownership, recording the track it qualified through. Any active
//! protocol admin can revoke it; the rent goes back to the granting admin.
//! Revoking stops new clubs only: clubs the wallet already owns keep running.
//! To change a wallet's track, revoke and grant again.

use anchor_lang::prelude::*;

use crate::{
    constants::{ADMIN_SEED, CLUB_CREATOR_SEED},
    errors::{admin, club},
    state::{AdminRecord, AdminStatus, ClubCreatorGrant, ClubCreatorTrack},
};

#[derive(Accounts)]
#[instruction(wallet: Pubkey)]
pub struct GrantClubCreator<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,
    #[account(seeds = [ADMIN_SEED, authority.key().as_ref()], bump = admin_record.bump,
        has_one = authority @ admin::UnauthorizedAdmin,
        constraint = admin_record.status == AdminStatus::Active @ admin::AdminDisabled)]
    pub admin_record: Account<'info, AdminRecord>,
    #[account(init, payer = authority, space = 8 + ClubCreatorGrant::INIT_SPACE,
        seeds = [CLUB_CREATOR_SEED, wallet.as_ref()], bump)]
    pub grant: Account<'info, ClubCreatorGrant>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct RevokeClubCreator<'info> {
    pub authority: Signer<'info>,
    #[account(seeds = [ADMIN_SEED, authority.key().as_ref()], bump = admin_record.bump,
        has_one = authority @ admin::UnauthorizedAdmin,
        constraint = admin_record.status == AdminStatus::Active @ admin::AdminDisabled)]
    pub admin_record: Account<'info, AdminRecord>,
    #[account(mut, close = granting_admin,
        seeds = [CLUB_CREATOR_SEED, grant.wallet.as_ref()], bump = grant.bump)]
    pub grant: Account<'info, ClubCreatorGrant>,
    /// CHECK: Receives the grant's rent; must be the admin who paid it.
    #[account(mut, address = grant.granted_by @ admin::UnauthorizedAdmin)]
    pub granting_admin: UncheckedAccount<'info>,
}

/// Grants a wallet the right to create clubs.
///
/// # Inputs
/// An active protocol admin (paying the rent), the wallet and its track.
/// # Errors
/// The signer is not an active protocol admin, or the wallet already has a
/// grant.
/// # Returns
/// `Ok(())` with the grant recorded.
pub fn handle_grant_club_creator(
    ctx: Context<GrantClubCreator>,
    wallet: Pubkey,
    track: ClubCreatorTrack,
) -> Result<()> {
    ctx.accounts.grant.set_inner(ClubCreatorGrant {
        wallet,
        track,
        granted_by: ctx.accounts.authority.key(),
        granted_at: Clock::get()?.unix_timestamp,
        bump: ctx.bumps.grant,
    });
    Ok(())
}

/// Revokes a wallet's right to create clubs.
///
/// # Inputs
/// An active protocol admin, the grant and the admin who granted it.
/// # Errors
/// The signer is not an active protocol admin, or the rent recipient is not
/// the granting admin.
/// # Returns
/// `Ok(())` with the grant closed. Clubs the wallet owns are unaffected.
pub fn handle_revoke_club_creator(_ctx: Context<RevokeClubCreator>) -> Result<()> {
    Ok(())
}

/// Reads the track of `wallet`'s grant from its PDA (seeds checked by the
/// caller's account constraints).
///
/// # Errors
/// `ClubCreatorGrantRequired` when the wallet has no grant.
pub(crate) fn creator_track(grant: &UncheckedAccount) -> Result<ClubCreatorTrack> {
    require!(
        !grant.data_is_empty() && grant.owner == &crate::ID,
        club::ClubCreatorGrantRequired
    );
    let data = grant.try_borrow_data()?;
    Ok(ClubCreatorGrant::try_deserialize(&mut &data[..])?.track)
}
