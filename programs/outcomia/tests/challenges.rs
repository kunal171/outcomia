//! Direct challenges against the compiled program: escrow, both invite modes,
//! refusals, cancellation, and conservation of every token.
#![allow(clippy::result_large_err)]
use anchor_lang::{
    prelude::Pubkey,
    solana_program::{instruction::Instruction, program_pack::Pack, system_program},
    AccountDeserialize, AccountSerialize, InstructionData, ToAccountMetas,
};
use anchor_spl::token::spl_token::state::{Account as TokenAccount, AccountState, Mint};
use litesvm::LiteSVM;
use outcomia::{constants::*, state::*};
use solana_account::Account;
use solana_keypair::Keypair;
use solana_message::{Message, VersionedMessage};
use solana_signer::Signer;
use solana_transaction::versioned::VersionedTransaction;

const PROGRAM: &[u8] = include_bytes!(concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../../target/deploy/outcomia.so"
));
const PAYOUT: u64 = 1_000_000;
const CASH: u64 = 50_000_000;
const CLOSE: i64 = 100;

fn pda(seed: &[u8], parts: &[&[u8]]) -> Pubkey {
    let mut seeds = vec![seed];
    seeds.extend_from_slice(parts);
    Pubkey::find_program_address(&seeds, &outcomia::ID).0
}
fn ix<T: ToAccountMetas, D: InstructionData>(accounts: T, data: D) -> Instruction {
    Instruction::new_with_bytes(outcomia::ID, &data.data(), accounts.to_account_metas(None))
}

struct World {
    svm: LiteSVM,
    mint: Pubkey,
    market: Pubkey,
    creator: Keypair,
    friend: Keypair,
    stranger: Keypair,
}

impl World {
    fn new() -> Self {
        let mut svm = LiteSVM::new();
        svm.add_program(outcomia::ID, PROGRAM).expect("program");
        let mint = Pubkey::new_unique();
        let mut data = vec![0; Mint::LEN];
        Mint::pack(
            Mint {
                mint_authority: None.into(),
                supply: 3 * CASH,
                decimals: 6,
                is_initialized: true,
                freeze_authority: None.into(),
            },
            &mut data,
        )
        .unwrap();
        put(&mut svm, mint, data, anchor_spl::token::ID);
        let id = [7; 32];
        let (market, bump) =
            Pubkey::find_program_address(&[PREDICTION_MARKET_SEED, &id], &outcomia::ID);
        let market_vault = pda(VAULT_SEED, &[market.as_ref(), mint.as_ref()]);
        tokens(
            &mut svm,
            market_vault,
            mint,
            pda(VAULT_AUTHORITY_SEED, &[market.as_ref()]),
            0,
        );
        tokens(
            &mut svm,
            pda(ASSET_VAULT_SEED, &[mint.as_ref()]),
            mint,
            pda(ASSET_AUTHORITY_SEED, &[mint.as_ref()]),
            3 * CASH,
        );
        store(
            &mut svm,
            market,
            &PredictionMarket {
                market_id: id,
                authority: Pubkey::new_unique(),
                resolver: Pubkey::new_unique(),
                fallback: None,
                collateral_mint: mint,
                collateral_vault: market_vault,
                metadata: Pubkey::new_unique(),
                question_hash: [1; 32],
                rules_hash: [2; 32],
                rules_uri: "ar://rules".into(),
                close_ts: CLOSE,
                earliest_resolution_ts: None,
                resolution_delay_seconds: 10,
                resolution_phase: PredictionResolutionPhase::Primary,
                status: PredictionStatus::Open,
                proposal: None,
                final_outcome: None,
                payout_per_contract: PAYOUT,
                price_tick: 10_000,
                yes_supply: 0,
                no_supply: 0,
                backing_reserve: 0,
                open_order_count: 0,
                bump,
            },
        );
        let mut w = Self {
            svm,
            mint,
            market,
            creator: Keypair::new(),
            friend: Keypair::new(),
            stranger: Keypair::new(),
        };
        for who in [w.creator.pubkey(), w.friend.pubkey(), w.stranger.pubkey()] {
            w.svm.airdrop(&who, 1_000_000_000).unwrap();
            w.trader(who);
        }
        w.clock(1);
        w
    }
    fn trader(&mut self, owner: Pubkey) {
        let (balance, bump) = Pubkey::find_program_address(
            &[ASSET_BALANCE_SEED, owner.as_ref(), self.mint.as_ref()],
            &outcomia::ID,
        );
        store(
            &mut self.svm,
            balance,
            &AssetBalance {
                owner,
                mint: self.mint,
                free: CASH,
                locked: 0,
                bump,
            },
        );
        let (position, bump) = Pubkey::find_program_address(
            &[
                PREDICTION_POSITION_SEED,
                self.market.as_ref(),
                owner.as_ref(),
            ],
            &outcomia::ID,
        );
        store(
            &mut self.svm,
            position,
            &PredictionPosition {
                market: self.market,
                owner,
                collateral_free: 0,
                collateral_locked: 0,
                yes_free: 0,
                yes_locked: 0,
                no_free: 0,
                no_locked: 0,
                bump,
            },
        );
    }
    fn clock(&mut self, now: i64) {
        let mut c = self.svm.get_sysvar::<anchor_lang::prelude::Clock>();
        c.unix_timestamp = now;
        self.svm.set_sysvar(&c);
    }
    fn balance(&self, owner: Pubkey) -> AssetBalance {
        self.load(pda(
            ASSET_BALANCE_SEED,
            &[owner.as_ref(), self.mint.as_ref()],
        ))
    }
    fn position(&self, owner: Pubkey) -> PredictionPosition {
        self.load(pda(
            PREDICTION_POSITION_SEED,
            &[self.market.as_ref(), owner.as_ref()],
        ))
    }
    fn load<T: AccountDeserialize>(&self, key: Pubkey) -> T {
        T::try_deserialize(&mut self.svm.get_account(&key).expect("account").data.as_slice())
            .expect("decode")
    }
    fn token_amount(&self, key: Pubkey) -> u64 {
        TokenAccount::unpack(&self.svm.get_account(&key).unwrap().data)
            .unwrap()
            .amount
    }
    fn challenge(&self, creator: Pubkey, id: u64) -> Pubkey {
        pda(
            CHALLENGE_SEED,
            &[self.market.as_ref(), creator.as_ref(), &id.to_le_bytes()],
        )
    }
    fn send(&mut self, instruction: Instruction, signers: &[&Keypair]) -> bool {
        self.svm.expire_blockhash();
        let msg = Message::new_with_blockhash(
            &[instruction],
            Some(&signers[0].pubkey()),
            &self.svm.latest_blockhash(),
        );
        self.svm
            .send_transaction(
                VersionedTransaction::try_new(VersionedMessage::Legacy(msg), signers).unwrap(),
            )
            .is_ok()
    }
    #[allow(clippy::too_many_arguments)]
    fn create_ix(
        &self,
        creator: Pubkey,
        id: u64,
        outcome: PredictionOutcome,
        price: u64,
        quantity: u64,
        invitee: Pubkey,
    ) -> Instruction {
        ix(
            outcomia::accounts::CreateChallenge {
                creator,
                market: self.market,
                creator_position: pda(
                    PREDICTION_POSITION_SEED,
                    &[self.market.as_ref(), creator.as_ref()],
                ),
                mint: self.mint,
                creator_balance: pda(ASSET_BALANCE_SEED, &[creator.as_ref(), self.mint.as_ref()]),
                challenge: self.challenge(creator, id),
                system_program: system_program::ID,
            },
            outcomia::instruction::CreateChallenge {
                challenge_id: id,
                outcome,
                price,
                quantity,
                invitee,
            },
        )
    }
    fn accept_ix(&self, creator: Pubkey, id: u64, acceptor: Pubkey, invite: Pubkey) -> Instruction {
        ix(
            outcomia::accounts::AcceptChallenge {
                acceptor,
                invite,
                creator,
                market: self.market,
                challenge: self.challenge(creator, id),
                creator_position: pda(
                    PREDICTION_POSITION_SEED,
                    &[self.market.as_ref(), creator.as_ref()],
                ),
                creator_balance: pda(ASSET_BALANCE_SEED, &[creator.as_ref(), self.mint.as_ref()]),
                acceptor_position: pda(
                    PREDICTION_POSITION_SEED,
                    &[self.market.as_ref(), acceptor.as_ref()],
                ),
                acceptor_balance: pda(ASSET_BALANCE_SEED, &[acceptor.as_ref(), self.mint.as_ref()]),
                mint: self.mint,
                asset_authority: pda(ASSET_AUTHORITY_SEED, &[self.mint.as_ref()]),
                asset_vault: pda(ASSET_VAULT_SEED, &[self.mint.as_ref()]),
                market_vault: pda(VAULT_SEED, &[self.market.as_ref(), self.mint.as_ref()]),
                token_program: anchor_spl::token::ID,
            },
            outcomia::instruction::AcceptChallenge {},
        )
    }
    fn cancel_ix(&self, signer: Pubkey, creator: Pubkey, id: u64) -> Instruction {
        ix(
            outcomia::accounts::CancelChallenge {
                signer,
                creator,
                market: self.market,
                challenge: self.challenge(creator, id),
                mint: self.mint,
                creator_balance: pda(ASSET_BALANCE_SEED, &[creator.as_ref(), self.mint.as_ref()]),
            },
            outcomia::instruction::CancelChallenge {},
        )
    }
    /// Global vault = every ledger's free + locked; market vault = reserve =
    /// payout × supply, with equal YES and NO supply.
    fn assert_conserved(&self) {
        let m: PredictionMarket = self.load(self.market);
        assert_eq!(m.yes_supply, m.no_supply);
        assert_eq!(m.backing_reserve, m.yes_supply * PAYOUT);
        assert_eq!(
            self.token_amount(pda(VAULT_SEED, &[self.market.as_ref(), self.mint.as_ref()])),
            m.backing_reserve
        );
        let ledgers: u64 = [&self.creator, &self.friend, &self.stranger]
            .iter()
            .map(|k| {
                let b = self.balance(k.pubkey());
                b.free + b.locked
            })
            .sum();
        assert_eq!(
            self.token_amount(pda(ASSET_VAULT_SEED, &[self.mint.as_ref()])),
            ledgers
        );
    }
}

fn put(svm: &mut LiteSVM, key: Pubkey, data: Vec<u8>, owner: Pubkey) {
    let lamports = svm.minimum_balance_for_rent_exemption(data.len());
    svm.set_account(
        key,
        Account {
            lamports,
            data,
            owner,
            executable: false,
            rent_epoch: 0,
        },
    )
    .unwrap();
}
fn store<T: AccountSerialize>(svm: &mut LiteSVM, key: Pubkey, value: &T) {
    let mut data = Vec::new();
    value.try_serialize(&mut data).unwrap();
    data.resize(data.len() + 256, 0);
    put(svm, key, data, outcomia::ID);
}
fn tokens(svm: &mut LiteSVM, key: Pubkey, mint: Pubkey, owner: Pubkey, amount: u64) {
    let mut data = vec![0; TokenAccount::LEN];
    TokenAccount::pack(
        TokenAccount {
            mint,
            owner,
            amount,
            delegate: None.into(),
            state: AccountState::Initialized,
            is_native: None.into(),
            delegated_amount: 0,
            close_authority: None.into(),
        },
        &mut data,
    )
    .unwrap();
    put(svm, key, data, anchor_spl::token::ID);
}

#[test]
fn invited_wallet_accepts_once_and_both_sides_are_backed() {
    let mut w = World::new();
    let (creator, friend) = (w.creator.pubkey(), w.friend.pubkey());
    let create = w.create_ix(creator, 1, PredictionOutcome::Yes, 600_000, 10, friend);
    assert!(w.send(create, &[&w.creator.insecure_clone()]));
    let c: Challenge = w.load(w.challenge(creator, 1));
    assert_eq!((c.stake, c.quantity, c.invitee), (6_000_000, 10, friend));
    let b = w.balance(creator);
    assert_eq!((b.free, b.locked), (CASH - 6_000_000, 6_000_000));
    w.assert_conserved();

    let rent_before = w.svm.get_account(&creator).unwrap().lamports;
    let accept = w.accept_ix(creator, 1, friend, friend);
    assert!(w.send(accept, &[&w.friend.insecure_clone()]));
    let (cb, fb) = (w.balance(creator), w.balance(friend));
    assert_eq!((cb.free, cb.locked), (CASH - 6_000_000, 0));
    assert_eq!((fb.free, fb.locked), (CASH - 4_000_000, 0));
    let (cp, fp) = (w.position(creator), w.position(friend));
    assert_eq!((cp.yes_free, cp.no_free), (10, 0));
    assert_eq!((fp.yes_free, fp.no_free), (0, 10));
    assert!(w
        .svm
        .get_account(&w.challenge(creator, 1))
        .is_none_or(|a| a.lamports == 0));
    assert!(w.svm.get_account(&creator).unwrap().lamports > rent_before);
    w.assert_conserved();

    // Closed: a second accept and a cancel both fail.
    let again = w.accept_ix(creator, 1, friend, friend);
    assert!(!w.send(again, &[&w.friend.insecure_clone()]));
    let cancel = w.cancel_ix(creator, creator, 1);
    assert!(!w.send(cancel, &[&w.creator.insecure_clone()]));
    w.assert_conserved();
}

#[test]
fn link_key_lets_any_holder_accept_but_nobody_without_it() {
    let mut w = World::new();
    let creator = w.creator.pubkey();
    let link = Keypair::new();
    let create = w.create_ix(creator, 2, PredictionOutcome::No, 300_000, 4, link.pubkey());
    assert!(w.send(create, &[&w.creator.insecure_clone()]));

    // The stranger signs as itself for both roles: wrong invite key.
    let stranger = w.stranger.pubkey();
    let wrong = w.accept_ix(creator, 2, stranger, stranger);
    assert!(!w.send(wrong, &[&w.stranger.insecure_clone()]));
    w.assert_conserved();

    // Whoever holds the link key accepts, paying and receiving as itself.
    let ok = w.accept_ix(creator, 2, stranger, link.pubkey());
    assert!(w.send(ok, &[&w.stranger.insecure_clone(), &link]));
    assert_eq!(w.position(creator).no_free, 4);
    assert_eq!(w.position(stranger).yes_free, 4);
    assert_eq!(w.balance(stranger).free, CASH - 2_800_000);
    assert_eq!(w.balance(creator).locked, 0);
    w.assert_conserved();
}

#[test]
fn bad_terms_self_invites_and_self_accepts_are_refused() {
    let mut w = World::new();
    let (creator, friend) = (w.creator.pubkey(), w.friend.pubkey());
    let signer = w.creator.insecure_clone();
    for (id, price, qty, invitee) in [
        (10, 0, 1, friend),
        (11, PAYOUT, 1, friend),
        (12, 605_000, 1, friend),
        (13, 500_000, 0, friend),
        (14, 500_000, 1, creator),
        (15, 500_000, 1, Pubkey::default()),
        (16, 500_000, CASH, friend),
    ] {
        let create = w.create_ix(creator, id, PredictionOutcome::Yes, price, qty, invitee);
        assert!(!w.send(create, &[&signer]), "challenge {id} was accepted");
    }
    assert_eq!(w.balance(creator).free, CASH);

    // Invite the friend, then try to accept as the creator with the friend's key.
    let create = w.create_ix(creator, 20, PredictionOutcome::Yes, 500_000, 2, friend);
    assert!(w.send(create, &[&signer]));
    let own = w.accept_ix(creator, 20, creator, friend);
    assert!(!w.send(own, &[&signer, &w.friend.insecure_clone()]));
    w.assert_conserved();
}

#[test]
fn accepting_needs_trading_and_enough_cash() {
    let mut w = World::new();
    let (creator, friend) = (w.creator.pubkey(), w.friend.pubkey());
    let signer = w.creator.insecure_clone();
    let create = w.create_ix(creator, 3, PredictionOutcome::Yes, 100_000, 60, friend);
    assert!(w.send(create, &[&signer]));
    // The friend needs 54 tokens but has 50: nothing changes.
    let accept = w.accept_ix(creator, 3, friend, friend);
    assert!(!w.send(accept.clone(), &[&w.friend.insecure_clone()]));
    assert_eq!(w.balance(friend).free, CASH);
    assert_eq!(w.balance(creator).locked, 6_000_000);
    w.assert_conserved();

    let create = w.create_ix(creator, 4, PredictionOutcome::Yes, 500_000, 2, friend);
    assert!(w.send(create, &[&signer]));
    w.clock(CLOSE);
    let late = w.accept_ix(creator, 4, friend, friend);
    assert!(!w.send(late, &[&w.friend.insecure_clone()]));
    let late = w.create_ix(creator, 5, PredictionOutcome::Yes, 500_000, 2, friend);
    assert!(!w.send(late, &[&signer]));
    w.assert_conserved();
}

#[test]
fn creator_cancels_anytime_and_anyone_cleans_up_after_close() {
    let mut w = World::new();
    let (creator, stranger) = (w.creator.pubkey(), w.stranger.pubkey());
    let signer = w.creator.insecure_clone();
    for id in [6, 7] {
        let create = w.create_ix(
            creator,
            id,
            PredictionOutcome::Yes,
            400_000,
            5,
            w.friend.pubkey(),
        );
        assert!(w.send(create, &[&signer]));
    }
    assert_eq!(w.balance(creator).locked, 4_000_000);

    // A stranger can't cancel while the market trades; the creator can.
    let early = w.cancel_ix(stranger, creator, 6);
    assert!(!w.send(early, &[&w.stranger.insecure_clone()]));
    let own = w.cancel_ix(creator, creator, 6);
    assert!(w.send(own, &[&signer]));
    assert_eq!(w.balance(creator).locked, 2_000_000);

    // After close, anyone returns the rest to the creator.
    w.clock(CLOSE);
    let cleanup = w.cancel_ix(stranger, creator, 7);
    assert!(w.send(cleanup, &[&w.stranger.insecure_clone()]));
    let b = w.balance(creator);
    assert_eq!((b.free, b.locked), (CASH, 0));
    assert_eq!(w.position(creator).yes_free, 0);
    w.assert_conserved();
}

#[test]
fn a_challenge_for_another_market_or_creator_cannot_be_used() {
    let mut w = World::new();
    let (creator, friend, stranger) = (w.creator.pubkey(), w.friend.pubkey(), w.stranger.pubkey());
    let create = w.create_ix(creator, 8, PredictionOutcome::Yes, 500_000, 2, friend);
    assert!(w.send(create, &[&w.creator.insecure_clone()]));
    // Naming a different creator points at another address and fails, and
    // cannot redirect the stake or rent.
    let mut spoof = w.accept_ix(creator, 8, friend, friend);
    spoof.accounts[2].pubkey = stranger;
    assert!(!w.send(spoof, &[&w.friend.insecure_clone()]));
    let mut spoof = w.cancel_ix(creator, creator, 8);
    spoof.accounts[1].pubkey = stranger;
    assert!(!w.send(spoof, &[&w.creator.insecure_clone()]));
    assert_eq!(w.balance(creator).locked, 1_000_000);
    w.assert_conserved();
}
