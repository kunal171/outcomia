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
                positions: [
                    1,
                    0b1111 << 1,
                    0b1111 << 5,
                    ((1 << 22) - 1) ^ ((1 << 9) - 1),
                ],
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
                lineup: (1 << 11) - 1,
                captain: 0,
                expected_winner_fee_bps,
                invitee: None,
                auto_match: false,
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

    f.set_clock(kickoff);
    f.ok(&admin, refund(admin.pubkey()));
    assert!(f.send(&admin, refund(admin.pubkey())).is_err());
    assert!(f.send(&wallet, enter(GameDayTier::Ten)).is_err());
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

#[test]
fn pairs_only_consented_same_tier_entries_and_settles_once() {
    let mut f = Fixture::new();
    f.configure();
    let operator = f.super_admin.insecure_clone();
    let player = f.owner.insecure_clone();
    let friend = solana_keypair::Keypair::new();
    let outsider = solana_keypair::Keypair::new();
    for wallet in [&friend, &outsider] {
        f.svm.airdrop(&wallet.pubkey(), 2_000_000_000).unwrap();
    }
    let (admin_record, bump) =
        Pubkey::find_program_address(&[ADMIN_SEED, operator.pubkey().as_ref()], &outcomia::ID);
    let mut data = Vec::new();
    AdminRecord {
        authority: operator.pubkey(),
        added_by: operator.pubkey(),
        status: AdminStatus::Active,
        bump,
    }
    .try_serialize(&mut data)
    .unwrap();
    f.store(admin_record, data, outcomia::ID);
    let mint = f.mint;
    let balances = [&player, &friend, &outsider].map(|wallet| {
        let owner = wallet.pubkey();
        let asset_balance = pda(&[ASSET_BALANCE_SEED, owner.as_ref(), mint.as_ref()]);
        let vault_authority = pda(&[ASSET_AUTHORITY_SEED, mint.as_ref()]);
        let asset_vault = pda(&[ASSET_VAULT_SEED, mint.as_ref()]);
        let token_program = anchor_spl::token::ID;
        let wallet_token = f.token_account(&owner, 100_000_000);
        f.ok(
            wallet,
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
        f.ok(
            wallet,
            ix(
                accounts::TransferAsset {
                    owner,
                    mint,
                    asset_balance,
                    wallet_token,
                    vault_authority,
                    asset_vault,
                    token_program,
                },
                instruction::DepositAsset {
                    amount: 100_000_000,
                },
            ),
        );
        asset_balance
    });

    // Test a winner, an explicit draw and an unproposed timeout with the
    // same cash accounts. No additional vault is created by any matchup.
    for (round, proposed, expected) in [
        (
            0,
            Some(PredictionResolution::Yes),
            [109_800_000, 90_000_000],
        ),
        (
            1,
            Some(PredictionResolution::Invalid),
            [109_800_000, 90_000_000],
        ),
        (2, None, [109_800_000, 90_000_000]),
    ] {
        let start = NOW + i64::from(round) * (GAMEDAY_RESULT_TIMEOUT + 3600);
        let kickoff = start + 600;
        let fixture_id = [120 + round; 32];
        f.set_clock(start);
        let fixture = pda(&[GAMEDAY_FIXTURE_SEED, &fixture_id]);
        f.ok(
            &operator,
            ix(
                accounts::RegisterGameDayFixture {
                    admin: operator.pubkey(),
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
                    positions: [
                        1,
                        0b1111 << 1,
                        0b1111 << 5,
                        ((1 << 22) - 1) ^ ((1 << 9) - 1),
                    ],
                    rules_hash: [5; 32],
                    winner_fee_bps: 100,
                },
            ),
        );
        let invitee = (round == 0).then_some(friend.pubkey());
        let [left, right, wrong] = [
            (&player, GameDayTier::Ten, invitee),
            (&friend, GameDayTier::Ten, None),
            (&outsider, GameDayTier::Fifty, None),
        ]
        .into_iter()
        .zip(balances)
        .map(|((wallet, tier, invitee), asset_balance)| {
            let owner = wallet.pubkey();
            let entry = pda(&[GAMEDAY_ENTRY_SEED, fixture.as_ref(), owner.as_ref()]);
            f.ok(
                wallet,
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
                        lineup_hash: [7; 32],
                        lineup: (1 << 11) - 1,
                        captain: 0,
                        expected_winner_fee_bps: 100,
                        invitee,
                        auto_match: round > 0,
                    },
                ),
            );
            entry
        })
        .collect::<Vec<_>>()
        .try_into()
        .unwrap();
        let matchup = pda(&[GAMEDAY_MATCH_SEED, left.as_ref(), right.as_ref()]);
        let pair = |caller, right, matchup| {
            ix(
                accounts::PairGameDay {
                    caller,
                    fixture,
                    left,
                    right,
                    matchup,
                    system_program: system_program::ID,
                },
                instruction::PairGameDay {},
            )
        };
        f.fails(
            &outsider,
            pair(
                outsider.pubkey(),
                wrong,
                pda(&[GAMEDAY_MATCH_SEED, left.as_ref(), wrong.as_ref()]),
            ),
            "GameDayPairUnavailable",
        );
        f.fails(
            &outsider,
            pair(outsider.pubkey(), right, matchup),
            "GameDayPairUnavailable",
        );
        if round == 0 {
            f.ok(&friend, pair(friend.pubkey(), right, matchup));
        } else {
            f.set_clock(kickoff);
            f.fails(
                &friend,
                pair(friend.pubkey(), right, matchup),
                "GameDayPairUnavailable",
            );
            f.ok(&operator, pair(operator.pubkey(), right, matchup));
        }
        assert!(f
            .send(&friend, pair(friend.pubkey(), right, matchup))
            .is_err());
        let refund = |caller, owner, entry, asset_balance| {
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
        f.fails(
            &player,
            refund(player.pubkey(), player.pubkey(), left, balances[0]),
            "GameDayPairUnavailable",
        );
        let settle = || {
            ix(
                accounts::SettleGameDay {
                    fixture,
                    matchup,
                    left,
                    right,
                    left_balance: balances[0],
                    right_balance: balances[1],
                },
                instruction::SettleGameDay {},
            )
        };
        if let Some(outcome) = proposed {
            f.set_clock(kickoff + 5400);
            f.ok(
                &operator,
                ix(
                    accounts::ProposeGameDay {
                        resolver: operator.pubkey(),
                        admin_record,
                        matchup,
                    },
                    instruction::ProposeGameDay {
                        outcome,
                        evidence_uri: "https://example.com/result.json".into(),
                        evidence_hash: [9; 32],
                    },
                ),
            );
            f.fails(&outsider, settle(), "PredictionProposalUnavailable");
            f.set_clock(kickoff + 5400 + GAMEDAY_REVIEW_SECONDS as i64);
        } else {
            f.set_clock(kickoff + GAMEDAY_RESULT_TIMEOUT - 1);
            f.fails(&outsider, settle(), "PredictionFallbackUnavailable");
            f.set_clock(kickoff + GAMEDAY_RESULT_TIMEOUT);
        }
        f.ok(&outsider, settle());
        assert!(f.send(&outsider, settle()).is_err());
        for (&address, expected) in balances.iter().zip(expected) {
            let b: AssetBalance = f.load(&address);
            assert_eq!((b.free, b.locked), (expected, 0));
        }
        let match_account: GameDayMatch = f.load(&matchup);
        assert_eq!(
            match_account.accrued_fee,
            if round == 0 { 200_000 } else { 0 }
        );
        f.ok(
            &friend,
            refund(friend.pubkey(), outsider.pubkey(), wrong, balances[2]),
        );
        assert_eq!(f.load::<AssetBalance>(&balances[2]).free, 100_000_000);
    }
    assert_eq!(
        f.token_amount(&pda(&[ASSET_VAULT_SEED, mint.as_ref()])),
        300_000_000
    );
}
