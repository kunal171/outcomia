//! Member roles, removal and leaving.
//!
//! The owner promotes and demotes admins. Admins remove members; only the
//! owner removes admins. Anyone but the owner may leave. Closing a membership
//! returns its rent to the departing wallet. Assets are unaffected: exits never
//! depend on membership.

use anchor_lang::prelude::*;

use crate::{
    constants::{CLUB_ADMIN_EXIT_SEED, CLUB_MEMBER_SEED, CLUB_RULES_CONFIG_SEED},
    errors::club,
    state::{Club, ClubAdminExit, ClubMember, ClubRole, ClubRulesConfig},
};

impl Club {
    /// Rejects any change to a closed club. Leaving and removal stay open.
    pub(crate) fn require_open(&self) -> Result<()> {
        require!(!self.closed, club::ClubClosed);
        Ok(())
    }

    /// Counts one more member, within the club type's member cap.
    pub(crate) fn admit(&mut self, rules: &ClubRulesConfig) -> Result<()> {
        self.require_open()?;
        require!(
            self.member_count < rules.member_cap(self.kind),
            club::ClubMemberCapReached
        );
        self.member_count = self
            .member_count
            .checked_add(1)
            .ok_or(club::ClubCounterMismatch)?;
        Ok(())
    }

    /// Promotes or demotes, holding promotions to the admin limit.
    pub(crate) fn set_role(
        &mut self,
        member: &mut ClubMember,
        role: ClubRole,
        rules: &ClubRulesConfig,
    ) -> Result<()> {
        self.require_open()?;
        if member.role == ClubRole::Member && role == ClubRole::Admin {
            require!(
                self.admin_count < u32::from(rules.max_club_admins),
                club::ClubAdminLimitReached
            );
        }
        self.change_role(member, role)
    }

    /// Updates counters for a membership that is closing.
    pub(crate) fn release(&mut self, member: &ClubMember) -> Result<()> {
        self.member_count = self
            .member_count
            .checked_sub(1)
            .ok_or(club::ClubCounterMismatch)?;
        if member.role == ClubRole::Admin {
            self.admin_count = self
                .admin_count
                .checked_sub(1)
                .ok_or(club::ClubCounterMismatch)?;
        }
        if self.pending_owner == Some(member.wallet) {
            self.pending_owner = None;
        }
        Ok(())
    }

    /// Moves a member between roles, keeping `admin_count` exact.
    pub(crate) fn change_role(&mut self, member: &mut ClubMember, role: ClubRole) -> Result<()> {
        match (member.role, role) {
            (ClubRole::Member, ClubRole::Admin) => {
                self.admin_count = self
                    .admin_count
                    .checked_add(1)
                    .ok_or(club::ClubCounterMismatch)?
            }
            (ClubRole::Admin, ClubRole::Member) => {
                self.admin_count = self
                    .admin_count
                    .checked_sub(1)
                    .ok_or(club::ClubCounterMismatch)?
            }
            _ => {}
        }
        member.role = role;
        Ok(())
    }
}

/// Records that `member`, an admin until now, stops being one.
///
/// # Errors
/// The exit account is missing.
fn record_exit(
    member: &ClubMember,
    exit: &mut Option<Box<Account<ClubAdminExit>>>,
    bump: Option<u8>,
) -> Result<()> {
    if member.role != ClubRole::Admin {
        return Ok(());
    }
    let (Some(exit), Some(bump)) = (exit, bump) else {
        return err!(club::ClubAdminExitMissing);
    };
    exit.set_inner(ClubAdminExit {
        club: member.club,
        wallet: member.wallet,
        left_at: Clock::get()?.unix_timestamp,
        bump,
    });
    Ok(())
}

#[derive(Accounts)]
pub struct SetClubMemberRole<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,
    #[account(mut, has_one = owner @ club::UnauthorizedClubOwner)]
    pub club: Account<'info, Club>,
    #[account(mut, seeds = [CLUB_MEMBER_SEED, club.key().as_ref(), member.wallet.as_ref()],
        bump = member.bump,
        constraint = member.wallet != club.owner @ club::ClubOwnerProtected)]
    pub member: Account<'info, ClubMember>,
    #[account(seeds = [CLUB_RULES_CONFIG_SEED], bump = club_rules.bump)]
    pub club_rules: Account<'info, ClubRulesConfig>,
    /// Required when the wallet stops being an admin; the owner pays its rent.
    #[account(init_if_needed, payer = owner, space = 8 + ClubAdminExit::INIT_SPACE,
        seeds = [CLUB_ADMIN_EXIT_SEED, club.key().as_ref(), member.wallet.as_ref()], bump)]
    pub admin_exit: Option<Box<Account<'info, ClubAdminExit>>>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct RemoveClubMember<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(mut)]
    pub club: Account<'info, Club>,
    #[account(seeds = [CLUB_MEMBER_SEED, club.key().as_ref(), admin.key().as_ref()],
        bump = admin_member.bump,
        constraint = admin_member.role == ClubRole::Admin @ club::UnauthorizedClubAdmin)]
    pub admin_member: Account<'info, ClubMember>,
    #[account(mut, close = wallet,
        seeds = [CLUB_MEMBER_SEED, club.key().as_ref(), wallet.key().as_ref()],
        bump = member.bump,
        constraint = member.wallet != club.owner @ club::ClubOwnerProtected)]
    pub member: Account<'info, ClubMember>,
    /// CHECK: The removed wallet; it only receives the membership rent.
    #[account(mut)]
    pub wallet: UncheckedAccount<'info>,
    /// Required when the wallet stops being an admin; the admin pays its rent.
    #[account(init_if_needed, payer = admin, space = 8 + ClubAdminExit::INIT_SPACE,
        seeds = [CLUB_ADMIN_EXIT_SEED, club.key().as_ref(), wallet.key().as_ref()], bump)]
    pub admin_exit: Option<Box<Account<'info, ClubAdminExit>>>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct LeaveClub<'info> {
    #[account(mut)]
    pub wallet: Signer<'info>,
    #[account(mut, constraint = club.owner != wallet.key() @ club::ClubOwnerProtected)]
    pub club: Account<'info, Club>,
    #[account(mut, close = wallet,
        seeds = [CLUB_MEMBER_SEED, club.key().as_ref(), wallet.key().as_ref()],
        bump = member.bump)]
    pub member: Account<'info, ClubMember>,
    /// Required when the wallet stops being an admin; the wallet pays its rent.
    #[account(init_if_needed, payer = wallet, space = 8 + ClubAdminExit::INIT_SPACE,
        seeds = [CLUB_ADMIN_EXIT_SEED, club.key().as_ref(), wallet.key().as_ref()], bump)]
    pub admin_exit: Option<Box<Account<'info, ClubAdminExit>>>,
    pub system_program: Program<'info, System>,
}

/// Promotes a member to admin or demotes an admin to member.
///
/// # Inputs
/// The club owner, a membership other than the owner's and the target role.
/// # Errors
/// Signer is not the owner, the target is the owner, promotion past the admin
/// limit, a demotion without the exit account, or counters are inconsistent.
/// # Returns
/// `Ok(())` with the role stored; setting the current role is a no-op.
pub fn handle_set_club_member_role(ctx: Context<SetClubMemberRole>, role: ClubRole) -> Result<()> {
    let accounts = ctx.accounts;
    if role != ClubRole::Admin {
        record_exit(
            &accounts.member,
            &mut accounts.admin_exit,
            ctx.bumps.admin_exit,
        )?;
    }
    accounts
        .club
        .set_role(&mut accounts.member, role, &accounts.club_rules)
}

/// Removes a member immediately.
///
/// # Inputs
/// A current club admin, the target membership and its wallet (rent destination).
/// # Errors
/// Signer is not an admin, the target is the owner, or a non-owner admin targets another admin.
/// # Returns
/// `Ok(())` after the membership closes; it also clears a pending ownership nomination.
pub fn handle_remove_club_member(ctx: Context<RemoveClubMember>) -> Result<()> {
    let accounts = ctx.accounts;
    require!(
        accounts.member.role == ClubRole::Member || accounts.admin.key() == accounts.club.owner,
        club::UnauthorizedClubOwner
    );
    record_exit(
        &accounts.member,
        &mut accounts.admin_exit,
        ctx.bumps.admin_exit,
    )?;
    accounts.club.release(&accounts.member)
}

/// Leaves the club.
///
/// # Inputs
/// The departing member (not the owner) and its membership.
/// # Errors
/// The signer owns the club or is not a member.
/// # Returns
/// `Ok(())` after the membership closes and its rent returns to the wallet.
pub fn handle_leave_club(ctx: Context<LeaveClub>) -> Result<()> {
    let accounts = ctx.accounts;
    record_exit(
        &accounts.member,
        &mut accounts.admin_exit,
        ctx.bumps.admin_exit,
    )?;
    accounts.club.release(&accounts.member)
}
