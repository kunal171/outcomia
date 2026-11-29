//! Club creator grants written straight into the test validator, so club
//! tests can create clubs without running the admin flow each time. The
//! grant instructions themselves are covered in `club_creators.rs`.
#![allow(dead_code)]

use anchor_lang::{prelude::Pubkey, AccountSerialize};
use litesvm::LiteSVM;
use outcomia::{
    constants::CLUB_CREATOR_SEED,
    state::{ClubCreatorGrant, ClubCreatorTrack},
};
use solana_account::Account;

pub fn creator_grant_pda(wallet: &Pubkey) -> Pubkey {
    Pubkey::find_program_address(&[CLUB_CREATOR_SEED, wallet.as_ref()], &outcomia::ID).0
}

/// Stores an Official-track grant for `wallet`.
pub fn store_creator_grant(svm: &mut LiteSVM, wallet: &Pubkey) {
    let (address, bump) =
        Pubkey::find_program_address(&[CLUB_CREATOR_SEED, wallet.as_ref()], &outcomia::ID);
    let mut data = Vec::new();
    ClubCreatorGrant {
        wallet: *wallet,
        track: ClubCreatorTrack::Official,
        granted_by: Pubkey::new_unique(),
        granted_at: 0,
        bump,
    }
    .try_serialize(&mut data)
    .unwrap();
    let lamports = svm.minimum_balance_for_rent_exemption(data.len());
    svm.set_account(
        address,
        Account {
            lamports,
            data,
            owner: outcomia::ID,
            executable: false,
            rent_epoch: 0,
        },
    )
    .unwrap();
}
