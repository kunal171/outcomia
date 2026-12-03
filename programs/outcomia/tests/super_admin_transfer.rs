//! Two-step super admin handover.
#![allow(clippy::result_large_err)]

#[path = "support/club_fixture.rs"]
mod club_fixture;
use club_fixture::*;
use outcomia::instructions::super_admin_transfer::{SuperAdminTransfer, SUPER_ADMIN_TRANSFER_SEED};

fn transfer_pda() -> Pubkey {
    pda(&[SUPER_ADMIN_TRANSFER_SEED])
}
fn config_pda() -> Pubkey {
    pda(&[PROTOCOL_CONFIG_SEED])
}
fn propose(signer: &Pubkey, new: Pubkey) -> Instruction {
    ix(
        outcomia::accounts::ProposeSuperAdmin {
            super_admin: *signer,
            protocol_config: config_pda(),
            transfer: transfer_pda(),
            system_program: system_program::ID,
        },
        outcomia::instruction::ProposeSuperAdmin {
            new_super_admin: new,
        },
    )
}
fn cancel(signer: &Pubkey) -> Instruction {
    ix(
        outcomia::accounts::CancelSuperAdminTransfer {
            super_admin: *signer,
            protocol_config: config_pda(),
            transfer: transfer_pda(),
        },
        outcomia::instruction::CancelSuperAdminTransfer {},
    )
}
fn accept(signer: &Pubkey, proposer: &Pubkey) -> Instruction {
    ix(
        outcomia::accounts::AcceptSuperAdmin {
            new_super_admin: *signer,
            protocol_config: config_pda(),
            transfer: transfer_pda(),
            proposer: *proposer,
        },
        outcomia::instruction::AcceptSuperAdmin {},
    )
}
fn wallet(f: &mut Fixture) -> Keypair {
    let k = Keypair::new();
    f.svm.airdrop(&k.pubkey(), SOL).unwrap();
    k
}

#[test]
fn only_the_proposed_wallet_takes_the_role() {
    let mut f = Fixture::new();
    let sa = f.super_admin.insecure_clone();
    let next = wallet(&mut f);
    let stranger = wallet(&mut f);

    f.fails(
        &stranger,
        propose(&stranger.pubkey(), next.pubkey()),
        "UnauthorizedSuperAdmin",
    );
    f.fails(&sa, propose(&sa.pubkey(), sa.pubkey()), "InvalidAdmin");
    f.fails(
        &sa,
        propose(&sa.pubkey(), Pubkey::default()),
        "InvalidAdmin",
    );

    // A later proposal replaces the earlier one.
    f.ok(&sa, propose(&sa.pubkey(), stranger.pubkey()));
    f.ok(&sa, propose(&sa.pubkey(), next.pubkey()));
    let pending: SuperAdminTransfer = f.load(&transfer_pda());
    assert_eq!(
        (pending.proposer, pending.new_super_admin),
        (sa.pubkey(), next.pubkey())
    );

    f.fails(
        &stranger,
        accept(&stranger.pubkey(), &sa.pubkey()),
        "NotProposedSuperAdmin",
    );
    f.fails(
        &next,
        accept(&next.pubkey(), &stranger.pubkey()),
        "UnauthorizedSuperAdmin",
    );
    let before = f.svm.get_account(&sa.pubkey()).unwrap().lamports;
    f.ok(&next, accept(&next.pubkey(), &sa.pubkey()));

    let config: ProtocolConfig = f.load(&config_pda());
    assert_eq!(config.super_admin, next.pubkey());
    // The proposal is closed and its rent went back to the proposer.
    assert!(f
        .svm
        .get_account(&transfer_pda())
        .is_none_or(|a| a.lamports == 0));
    assert!(f.svm.get_account(&sa.pubkey()).unwrap().lamports > before);

    // The old key lost the role; the new one has it.
    f.fails(
        &sa,
        propose(&sa.pubkey(), stranger.pubkey()),
        "UnauthorizedSuperAdmin",
    );
    f.ok(&next, propose(&next.pubkey(), sa.pubkey()));
}

#[test]
fn the_super_admin_cancels_a_proposal() {
    let mut f = Fixture::new();
    let sa = f.super_admin.insecure_clone();
    let next = wallet(&mut f);
    f.ok(&sa, propose(&sa.pubkey(), next.pubkey()));
    f.fails(&next, cancel(&next.pubkey()), "UnauthorizedSuperAdmin");
    f.ok(&sa, cancel(&sa.pubkey()));
    f.fails(
        &next,
        accept(&next.pubkey(), &sa.pubkey()),
        "AccountNotInitialized",
    );
    let config: ProtocolConfig = f.load(&config_pda());
    assert_eq!(config.super_admin, sa.pubkey());
}
