//! Exercise GameDay stakes through the same SPL custody instructions as trading.
#![allow(clippy::result_large_err)]

#[path = "support/club_fixture.rs"]
mod club_fixture;
use anchor_lang::{prelude::Pubkey, solana_program::system_program, AccountSerialize};
use club_fixture::*;
use outcomia::{accounts, instruction};
use solana_signer::Signer;

#[test]
fn entry_uses_existing_usdc_vault_and_refunds_only_its_lock() {
    let mut f = Fixture::new();
    f.configure();
    let admin = f.super_admin.insecure_clone();
    let wallet = f.owner.insecure_clone();
    let owner = wallet.pubkey();
    let mint = f.mint;
    let kickoff = NOW + 600;
    let fixture_id = [17; 32];
    let fixture = pda(&[GAMEDAY_FIXTURE_SEED, &fixture_id]);
    let (admin_record, bump) =
        Pubkey::find_program_address(&[ADMIN_SEED, admin.pubkey().as_ref()], &outcomia::ID);
    let mut data = Vec::new();
    AdminRecord {
        authority: admin.pubkey(),
        added_by: admin.pubkey(),
        status: AdminStatus::Active,
        bump,
    }
    .try_serialize(&mut data)
    .unwrap();
    f.store(admin_record, data, outcomia::ID);

    let register = |mint, winner_fee_bps| {
        ix(
            accounts::RegisterGameDayFixture {
                admin: admin.pubkey(),
                admin_record,
                club_rules: rules_pda(),
                mint,
                fixture,
                system_program: system_program::ID,
            },
            instruction::RegisterGameDayFixture {
                fixture_id,
                kickoff,
                roster_hash: [4; 32],
                rules_hash: [5; 32],
                winner_fee_bps,
            },
        )
    };
    let another_mint = Pubkey::new_unique();
    let mint_account = f.svm.get_account(&mint).unwrap();
    f.svm.set_account(another_mint, mint_account).unwrap();
    f.fails(&admin, register(another_mint, 100), "InvalidGameDayMint");
    f.fails(&admin, register(mint, 1_001), "FeeRateTooHigh");
    f.ok(&admin, register(mint, 100));

    let asset_balance = pda(&[ASSET_BALANCE_SEED, owner.as_ref(), mint.as_ref()]);
    let vault_authority = pda(&[ASSET_AUTHORITY_SEED, mint.as_ref()]);
    let asset_vault = pda(&[ASSET_VAULT_SEED, mint.as_ref()]);
    let token_program = anchor_spl::token::ID;
    let wallet_token = f.token_account(&owner, 120_000_000);
    f.ok(
        &wallet,
        ix(
            accounts::InitializeAssetBalance {
                owner,
                mint,
                asset_balance,
                vault_authority,
                asset_vault,
                token_program,
                system_program: system_program::ID,
            },
            instruction::InitializeAssetBalance {},
        ),
    );
    let transfer = || accounts::TransferAsset {
        owner,
        mint,
        asset_balance,
        wallet_token,
        vault_authority,
        asset_vault,
        token_program,
    };
    f.ok(
        &wallet,
        ix(transfer(), instruction::DepositAsset { amount: 90_000_000 }),
    );

    let entry = pda(&[GAMEDAY_ENTRY_SEED, fixture.as_ref(), owner.as_ref()]);
    let enter_at = |tier, expected_winner_fee_bps| {
        ix(
            accounts::EnterGameDay {
                owner,
                fixture,
                asset_balance,
                entry,
                system_program: system_program::ID,
            },
            instruction::EnterGameDay {
                tier,
                lineup_hash: [3; 32],
                expected_winner_fee_bps,
            },
        )
    };
    let enter = |tier| enter_at(tier, 100);
    let refund = |caller| {
        ix(
            accounts::RefundGameDayEntry {
                caller,
                owner,
                fixture,
                entry,
                asset_balance,
            },
            instruction::RefundGameDayEntry {},
        )
    };

    f.fails(&wallet, enter_at(GameDayTier::Ten, 200), "FeeQuoteChanged");
    f.fails(
        &wallet,
        enter(GameDayTier::Hundred),
        "InsufficientFreeBalance",
    );
    assert!(f.svm.get_account(&entry).is_none());
    f.ok(&wallet, enter(GameDayTier::Fifty));
    assert!(f.send(&wallet, enter(GameDayTier::Ten)).is_err());
    let cash: AssetBalance = f.load(&asset_balance);
    assert_eq!((cash.free, cash.locked), (40_000_000, 50_000_000));
    assert_eq!(f.token_amount(&asset_vault), 90_000_000);
    f.fails(
        &wallet,
        ix(
            transfer(),
            instruction::WithdrawAsset { amount: 41_000_000 },
        ),
        "InsufficientFreeBalance",
    );
    f.fails(&admin, refund(admin.pubkey()), "GameDayRefundRequiresOwner");

    f.ok(&wallet, refund(owner));
    f.ok(&wallet, enter(GameDayTier::Ten));
    f.set_clock(kickoff);
    f.ok(&admin, refund(admin.pubkey()));
    assert!(f.send(&admin, refund(admin.pubkey())).is_err());
    f.fails(&wallet, enter(GameDayTier::Ten), "GameDayEntryClosed");
    let cash: AssetBalance = f.load(&asset_balance);
    assert_eq!((cash.free, cash.locked), (90_000_000, 0));
    f.ok(
        &wallet,
        ix(
            transfer(),
            instruction::WithdrawAsset { amount: 90_000_000 },
        ),
    );
    assert_eq!(f.token_amount(&wallet_token), 120_000_000);
    assert_eq!(f.token_amount(&asset_vault), 0);
}
