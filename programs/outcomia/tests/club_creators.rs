//! LiteSVM coverage for club creator grants: only granted wallets create
//! clubs, only active protocol admins grant and revoke, and revoking leaves
//! existing clubs running.

#![allow(clippy::result_large_err)]

#[path = "support/club_fixture.rs"]
mod club_fixture;
use club_fixture::*;

fn admin_pda(wallet: &Pubkey) -> Pubkey {
    pda(&[ADMIN_SEED, wallet.as_ref()])
}

impl Fixture {
    /// A funded wallet with no grant.
    fn fresh_wallet(&mut self) -> Keypair {
        let k = Keypair::new();
        self.svm.airdrop(&k.pubkey(), 5 * SOL).unwrap();
        k
    }
    /// A funded protocol admin record stored directly; the admin flow is covered elsewhere.
    fn protocol_admin(&mut self, status: AdminStatus) -> Keypair {
        let k = self.fresh_wallet();
        let (address, bump) =
            Pubkey::find_program_address(&[ADMIN_SEED, k.pubkey().as_ref()], &outcomia::ID);
        let mut data = Vec::new();
        AdminRecord {
            authority: k.pubkey(),
            added_by: self.super_admin.pubkey(),
            status,
            bump,
        }
        .try_serialize(&mut data)
        .unwrap();
        self.store(address, data, outcomia::ID);
        k
    }
}

fn grant(admin: &Pubkey, wallet: &Pubkey, track: ClubCreatorTrack) -> Instruction {
    ix(
        outcomia::accounts::GrantClubCreator {
            authority: *admin,
            admin_record: admin_pda(admin),
            grant: creator_grant_pda(wallet),
            system_program: system_program::ID,
        },
        outcomia::instruction::GrantClubCreator {
            wallet: *wallet,
            track,
        },
    )
}
fn revoke(admin: &Pubkey, wallet: &Pubkey, granting_admin: &Pubkey) -> Instruction {
    ix(
        outcomia::accounts::RevokeClubCreator {
            authority: *admin,
            admin_record: admin_pda(admin),
            grant: creator_grant_pda(wallet),
            granting_admin: *granting_admin,
        },
        outcomia::instruction::RevokeClubCreator {},
    )
}
fn create(owner: &Pubkey, id: u8) -> Instruction {
    let club = club_pda(id);
    ix(
        outcomia::accounts::CreateClub {
            owner: *owner,
            club_rules: rules_pda(),
            owner_record: pda(&[CLUB_OWNER_SEED, owner.as_ref()]),
            club,
            owner_member: member_pda(&club, owner),
            creator_grant: creator_grant_pda(owner),
            system_program: system_program::ID,
        },
        outcomia::instruction::CreateClub {
            club_id: [id; 32],
            name: format!("Club {id}"),
            kind: ClubKind::Public,
        },
    )
}

#[test]
fn only_granted_wallets_create_clubs_and_the_club_records_the_track() {
    let mut f = Fixture::new();
    let admin = f.protocol_admin(AdminStatus::Active);
    let wallet = f.fresh_wallet();
    f.fails(
        &wallet,
        create(&wallet.pubkey(), 1),
        "ClubCreatorGrantRequired",
    );

    f.set_clock(NOW + 5);
    f.ok(
        &admin,
        grant(
            &admin.pubkey(),
            &wallet.pubkey(),
            ClubCreatorTrack::Leaderboard,
        ),
    );
    let stored: ClubCreatorGrant = f.load(&creator_grant_pda(&wallet.pubkey()));
    assert_eq!(
        (
            stored.wallet,
            stored.track,
            stored.granted_by,
            stored.granted_at
        ),
        (
            wallet.pubkey(),
            ClubCreatorTrack::Leaderboard,
            admin.pubkey(),
            NOW + 5
        )
    );
    f.ok(&wallet, create(&wallet.pubkey(), 1));
    assert_eq!(f.club(1).creator_track, Some(ClubCreatorTrack::Leaderboard));
    assert_eq!(f.club(1).owner, wallet.pubkey());
}

#[test]
fn only_active_protocol_admins_grant_and_a_grant_exists_once() {
    let mut f = Fixture::new();
    let admin = f.protocol_admin(AdminStatus::Active);
    let disabled = f.protocol_admin(AdminStatus::Disabled);
    let outsider = f.fresh_wallet();
    let wallet = f.fresh_wallet();

    f.fails(
        &outsider,
        grant(
            &outsider.pubkey(),
            &wallet.pubkey(),
            ClubCreatorTrack::Official,
        ),
        "AccountNotInitialized",
    );
    f.fails(
        &disabled,
        grant(
            &disabled.pubkey(),
            &wallet.pubkey(),
            ClubCreatorTrack::Official,
        ),
        "AdminDisabled",
    );
    f.ok(
        &admin,
        grant(
            &admin.pubkey(),
            &wallet.pubkey(),
            ClubCreatorTrack::Official,
        ),
    );
    // A second grant fails: revoke first to change the track.
    assert!(f
        .send(
            &admin,
            grant(&admin.pubkey(), &wallet.pubkey(), ClubCreatorTrack::Event),
        )
        .is_err());
}

#[test]
fn revoking_refunds_the_granting_admin_and_keeps_existing_clubs() {
    let mut f = Fixture::new();
    let granter = f.protocol_admin(AdminStatus::Active);
    let other = f.protocol_admin(AdminStatus::Active);
    let outsider = f.fresh_wallet();
    let wallet = f.fresh_wallet();
    f.ok(
        &granter,
        grant(
            &granter.pubkey(),
            &wallet.pubkey(),
            ClubCreatorTrack::ActiveMember,
        ),
    );
    f.ok(&wallet, create(&wallet.pubkey(), 1));

    f.fails(
        &outsider,
        revoke(&outsider.pubkey(), &wallet.pubkey(), &granter.pubkey()),
        "AccountNotInitialized",
    );
    // The rent can only go back to the admin who paid it.
    f.fails(
        &other,
        revoke(&other.pubkey(), &wallet.pubkey(), &other.pubkey()),
        "UnauthorizedAdmin",
    );
    let grant_address = creator_grant_pda(&wallet.pubkey());
    let rent = f.svm.get_account(&grant_address).unwrap().lamports;
    let before = f.svm.get_balance(&granter.pubkey()).unwrap();
    f.ok(
        &other,
        revoke(&other.pubkey(), &wallet.pubkey(), &granter.pubkey()),
    );
    assert_eq!(f.svm.get_balance(&granter.pubkey()).unwrap(), before + rent);
    assert!(f
        .svm
        .get_account(&grant_address)
        .is_none_or(|a| a.data.is_empty()));

    // The existing club keeps running; a new one needs a new grant.
    let club = f.club(1);
    assert!(!club.closed);
    assert_eq!(club.owner, wallet.pubkey());
    f.fails(
        &wallet,
        create(&wallet.pubkey(), 2),
        "ClubCreatorGrantRequired",
    );
    f.ok(
        &granter,
        grant(&granter.pubkey(), &wallet.pubkey(), ClubCreatorTrack::Event),
    );
    f.ok(&wallet, create(&wallet.pubkey(), 2));
    assert_eq!(f.club(2).creator_track, Some(ClubCreatorTrack::Event));
}
