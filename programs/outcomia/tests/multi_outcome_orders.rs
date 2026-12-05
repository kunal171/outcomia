//! # Multi-Outcome Prediction Markets: Order Book & Settlement Integration Tests
//!
//! This integration test suite exercises the complete lifecycle of Outcomia's multi-outcome
//! prediction markets (2 to 8 distinct mutually exclusive outcomes) under simulated Solana
//! SBF execution via LiteSVM:
//!
//! 1. **Order Book Initialization (`InitializeMultiOutcomeBook`)**:
//!    - Authority and role-based access control (RBAC): only the active-admin creator can initialize.
//!    - State transition: creates the root `MultiOutcomeBook` account with sequence counter `next_order_id = 1`.
//!    - Defense-in-depth: rejects non-admin, disabled admin, unauthorized caller, and duplicate initializations.
//!
//! 2. **Resting Order Placement (`PlaceMultiOutcomeOrder`)**:
//!    - Escrow & Collateral Locking:
//!      - **Bid**: locks `price * quantity` collateral atoms from the trader's shared `AssetBalance.free` into `locked`.
//!      - **Ask**: locks `quantity` outcome contracts from the trader's `MultiOutcomePosition.free[outcome]` into `locked[outcome]`.
//!    - Book Queue Management: appends order reference `(order_pubkey, order_id, outcome, side, price)` to the book vector.
//!    - Grid & Spread Validation:
//!      - Rejects orders crossing existing opposite-side best prices (resting placements must not cross).
//!      - Enforces exact price ticks (`price % price_tick == 0`) and quantity lots (`quantity % quantity_lot == 0`).
//!      - Enforces price cap (`price < payout_per_contract`) and strict sequence matching (`order_id == next_order_id`).
//!
//! 3. **Owner Cancellation (`CancelMultiOutcomeOrder`)**:
//!    - Escrow Refund: returns locked collateral atoms (for Bids) or locked outcome contracts (for Asks) back to `free`.
//!    - Book Repair: removes order reference from `book.orders` and marks account status as `OrderStatus::Canceled`.
//!    - Access Control & Timing: rejects non-owner cancellation and cancellation replays.
//!    - Lifecycle Invariant: cancellation remains permissionless and available even after trading cutoff, freeze, and final resolution.
//!
//! 4. **Best-Price FIFO Matching (`MatchMultiOutcomeOrder`)**:
//!    - Execution Price: executed at resting **maker** price, protecting makers and rewarding price improvement.
//!    - Priority Enforcement: rejects matches if maker is not at best price, or not at the FIFO head for that price.
//!    - Fee Accounting: calculates quote-denominated protocol taker fee in basis points; maker pays 0 maker fee.
//!    - Settlement:
//!      - **Bid Taker**: taker pays `(cost + fee)` from cash; maker receives `cost` in cash; contracts transfer from maker locked to taker free.
//!      - **Ask Taker**: taker provides contracts; receives `(cost - fee)` net proceeds; maker cash locked is debited; maker receives contracts.
//!    - Partial Fills: remaining maker quantity is decremented; order remains `Open` with partial locked escrow.
//!    - Full Fills: maker order transitions to `OrderStatus::Filled` and is pruned from `book.orders`.
//!
//! 5. **Protocol Fee Withdrawal (`WithdrawMultiOutcomeFees`)**:
//!    - Transfers accumulated trading fees from the global asset vault to a super-admin token account via SPL transfer.
//!    - Rejects non-super-admin callers and withdrawals exceeding accrued fees.
//!
//! 6. **Outcome Resolution & Redemption Lifecycle**:
//!    - **Proposal (`ProposeMultiOutcome`)**: primary resolver publishes outcome with IPFS/Arweave URI and SHA-256 evidence hash.
//!    - **Delay & Finalization (`AdvanceMultiOutcome`)**:
//!      - Action 0: freezes market at cutoff timestamp.
//!      - Action 2: finalizes proposed outcome after resolution review delay matures.
//!      - Action 3: falls back to `Invalid` outcome if resolver timeout expires.
//!    - **Winning Outcome Redemption (`RedeemMultiOutcome`)**:
//!      - Winning outcome contracts redeem 1:1 for face payout `P` collateral atoms.
//!      - Losing outcome contracts burn for 0 payout without failing or draining the vault.
//!    - **Invalid Outcome Redemption (`RedeemMultiOutcome`)**:
//!      - Strictly enforces `(L * P) % N == 0` so each outcome contract yields exact equal refund `(L * P) / N` with zero dust loss.
#![allow(clippy::result_large_err, clippy::too_many_arguments)]
use anchor_lang::{
    prelude::{Clock, Pubkey},
    solana_program::{
        instruction::{AccountMeta, Instruction},
        program_pack::Pack,
        system_program,
    },
    AccountDeserialize, AccountSerialize, InstructionData, ToAccountMetas,
};
use anchor_spl::token::spl_token::state::{Account as TokenAccount, AccountState, Mint};
use litesvm::{types::TransactionResult, LiteSVM};
use outcomia::{constants::*, state::*};
use solana_account::Account;
use solana_keypair::Keypair;
use solana_message::{Message, VersionedMessage};
use solana_signer::Signer;
use solana_transaction::versioned::VersionedTransaction;
mod support;
use support::events::single_event;

/// Compiled SBF bytecode of the `outcomia` Anchor program loaded into LiteSVM.
const PROGRAM: &[u8] = include_bytes!(concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../../target/deploy/outcomia.so"
));

/// Canonical program-derived address (PDA) derivation helper for test fixtures.
fn pda(seed: &[u8], parts: &[&[u8]]) -> Pubkey {
    let mut seeds = vec![seed];
    seeds.extend_from_slice(parts);
    Pubkey::find_program_address(&seeds, &outcomia::ID).0
}

/// Installs dispute settings with 1-second windows, so finalization keeps
/// waiting only for each market's review delay.
/// The protocol treasury in the test dispute settings.
const TREASURY: Pubkey = Pubkey::new_from_array([0x7e; 32]);

fn install_dispute_config(svm: &mut LiteSVM) {
    let (address, bump) = Pubkey::find_program_address(&[DISPUTE_CONFIG_SEED], &outcomia::ID);
    let mut data = Vec::new();
    DisputeConfig {
        club_window_seconds: 1,
        regular_window_seconds: 1,
        bond_tokens: 1,
        ruling_deadline_seconds: 7 * 24 * 60 * 60,
        treasury: TREASURY,
        bump,
        reserved: [0; 64],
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

/// Serializes and stores an Anchor account directly into the LiteSVM state database.
fn store<T: AccountSerialize>(svm: &mut LiteSVM, key: Pubkey, value: &T) {
    let mut data = Vec::new();
    value
        .try_serialize(&mut data)
        .expect("fixture serialization");
    if let Some(old) = svm.get_account(&key) {
        data.resize(old.data.len().max(data.len()), 0);
    }
    svm.set_account(
        key,
        Account {
            lamports: svm.minimum_balance_for_rent_exemption(data.len()),
            data,
            owner: outcomia::ID,
            executable: false,
            rent_epoch: 0,
        },
    )
    .expect("store state");
}

/// Complete test fixture containing the in-process LiteSVM runtime, participant keypairs,
/// mint configurations, and helper methods for building and executing multi-outcome instructions.
struct Fixture {
    /// In-process Solana virtual machine.
    svm: LiteSVM,
    /// Protocol super-admin and primary market creator/resolver.
    admin: Keypair,
    /// Distinct secondary administrator for fallback resolution windows.
    fallback_admin: Keypair,
    /// Standard trader/maker wallet.
    owner: Keypair,
    /// Counterparty trader/taker wallet.
    taker: Keypair,
    /// Malicious/unauthorized keypair used to test rejection of unauthorized instructions.
    attacker: Keypair,
    /// SPL collateral mint address (e.g. tUSDC with 6 decimals).
    mint: Pubkey,
    /// SPL token account holding collateral for `owner`.
    wallet_owner: Pubkey,
    /// SPL token account holding collateral for `taker`.
    wallet_taker: Pubkey,
    /// SPL token account holding collateral for `admin`.
    wallet_admin: Pubkey,
    /// SPL token account of the protocol treasury.
    wallet_treasury: Pubkey,
    /// Unique 32-byte market identifier.
    id: [u8; 32],
}

impl Fixture {
    /// Initializes a fresh test fixture with funded keypairs, deployed program bytecode,
    /// initialized SPL mint and token accounts, active admin records, and singleton protocol config.
    fn new() -> Self {
        let mut svm = LiteSVM::new();
        svm.add_program(outcomia::ID, PROGRAM).expect("program");
        install_dispute_config(&mut svm);
        let admin = Keypair::new();
        let fallback_admin = Keypair::new();
        let owner = Keypair::new();
        let taker = Keypair::new();
        let attacker = Keypair::new();

        // Airdrop SOL to cover rent exemption and transaction fees
        for party in [&admin, &fallback_admin, &owner, &taker, &attacker] {
            svm.airdrop(&party.pubkey(), 5_000_000_000).expect("rent");
        }

        // Initialize chain clock at unix timestamp 100
        let mut clock = svm.get_sysvar::<Clock>();
        clock.unix_timestamp = 100;
        svm.set_sysvar(&clock);

        // Initialize SPL collateral mint with 6 decimals (1 token = 1_000_000 atoms)
        let mint = Pubkey::new_unique();
        let mut data = vec![0; Mint::LEN];
        Mint::pack(
            Mint {
                mint_authority: Some(admin.pubkey()).into(),
                supply: 1_000_000_000,
                decimals: 6,
                is_initialized: true,
                freeze_authority: Some(admin.pubkey()).into(),
            },
            &mut data,
        )
        .expect("mint");
        svm.set_account(
            mint,
            Account {
                lamports: svm.minimum_balance_for_rent_exemption(data.len()),
                data,
                owner: anchor_spl::token::ID,
                executable: false,
                rent_epoch: 0,
            },
        )
        .expect("store mint");

        // Helper to construct and fund an SPL token account for a given owner
        let make_wallet = |svm: &mut LiteSVM, owner_key: Pubkey, initial_amount: u64| -> Pubkey {
            let wallet = Pubkey::new_unique();
            let mut data = vec![0; TokenAccount::LEN];
            TokenAccount::pack(
                TokenAccount {
                    mint,
                    owner: owner_key,
                    amount: initial_amount,
                    delegate: None.into(),
                    state: AccountState::Initialized,
                    is_native: None.into(),
                    delegated_amount: 0,
                    close_authority: None.into(),
                },
                &mut data,
            )
            .expect("pack token account");
            svm.set_account(
                wallet,
                Account {
                    lamports: svm.minimum_balance_for_rent_exemption(data.len()),
                    data,
                    owner: anchor_spl::token::ID,
                    executable: false,
                    rent_epoch: 0,
                },
            )
            .expect("store token account");
            wallet
        };

        // Pre-fund wallets with collateral atoms
        let wallet_owner = make_wallet(&mut svm, owner.pubkey(), 100_000_000);
        let wallet_taker = make_wallet(&mut svm, taker.pubkey(), 100_000_000);
        let wallet_admin = make_wallet(&mut svm, admin.pubkey(), 0);
        let wallet_treasury = make_wallet(&mut svm, TREASURY, 0);

        let mut f = Self {
            svm,
            admin,
            fallback_admin,
            owner,
            taker,
            attacker,
            mint,
            wallet_owner,
            wallet_taker,
            wallet_admin,
            wallet_treasury,
            id: [42; 32],
        };

        // Set up active admin authority and 100 bps (1%) protocol taker fee
        f.admin_status(AdminStatus::Active);
        f.set_protocol_fee(100);
        f
    }

    /// Canonical multi-outcome market PDA: `["multi_market", market_id]`.
    fn market_key(&self) -> Pubkey {
        pda(MULTI_OUTCOME_MARKET_SEED, &[&self.id])
    }

    /// Canonical multi-outcome position PDA: `["multi_position", market, owner]`.
    fn position_key(&self, user: &Pubkey) -> Pubkey {
        pda(
            MULTI_OUTCOME_POSITION_SEED,
            &[self.market_key().as_ref(), user.as_ref()],
        )
    }

    /// Shared custody asset balance PDA: `["asset_balance", user, mint]`.
    fn balance_key(&self, user: &Pubkey) -> Pubkey {
        pda(ASSET_BALANCE_SEED, &[user.as_ref(), self.mint.as_ref()])
    }

    /// Canonical multi-outcome order book root PDA: `["multi_book", market]`.
    fn book_key(&self) -> Pubkey {
        pda(MULTI_OUTCOME_BOOK_SEED, &[self.market_key().as_ref()])
    }

    /// Canonical resting order PDA: `["multi_order", book, order_id_le]`.
    fn order_key(&self, order_id: u64) -> Pubkey {
        pda(
            MULTI_OUTCOME_ORDER_SEED,
            &[self.book_key().as_ref(), &order_id.to_le_bytes()],
        )
    }

    /// Canonical market reserve vault PDA: `["vault", market, mint]`.
    fn reserve(&self) -> Pubkey {
        pda(
            VAULT_SEED,
            &[self.market_key().as_ref(), self.mint.as_ref()],
        )
    }

    /// Global shared asset vault PDA: `["asset_vault", mint]`.
    fn global(&self) -> Pubkey {
        pda(ASSET_VAULT_SEED, &[self.mint.as_ref()])
    }

    /// Market metadata PDA: `["market_metadata", market]`.
    fn metadata(&self) -> Pubkey {
        pda(MARKET_METADATA_SEED, &[self.market_key().as_ref()])
    }

    /// Singleton protocol configuration PDA: `["protocol_config"]`.
    fn config_key(&self) -> Pubkey {
        pda(PROTOCOL_CONFIG_SEED, &[])
    }

    /// Updates the administrator record status (Active or Disabled) for `self.admin`.
    fn admin_status(&mut self, status: AdminStatus) {
        let key = pda(ADMIN_SEED, &[self.admin.pubkey().as_ref()]);
        let bump = Pubkey::find_program_address(
            &[ADMIN_SEED, self.admin.pubkey().as_ref()],
            &outcomia::ID,
        )
        .1;
        store(
            &mut self.svm,
            key,
            &AdminRecord {
                authority: self.admin.pubkey(),
                added_by: self.admin.pubkey(),
                status,
                bump,
            },
        );
    }

    /// Sets the protocol-wide taker fee in basis points (e.g. 100 = 1.00%).
    fn set_protocol_fee(&mut self, taker_fee_bps: u16) {
        let (key, bump) = Pubkey::find_program_address(&[PROTOCOL_CONFIG_SEED], &outcomia::ID);
        store(
            &mut self.svm,
            key,
            &ProtocolConfig {
                super_admin: self.admin.pubkey(),
                taker_fee_bps,
                bump,
            },
        );
    }

    /// Generates standard immutable economic terms for an `N`-outcome prediction market:
    /// - Payout per contract: 1_000_000 atoms (1 full collateral token).
    /// - Price tick: 10_000 atoms (0.01 tokens).
    /// - Quantity lot size: `count` (ensures `(quantity_lot * payout) % count == 0` for exact Invalid refunds).
    /// - Close timestamp: 200; Fallback window: 250..300.
    fn terms(&self, count: u8) -> MultiOutcomeTerms {
        MultiOutcomeTerms {
            resolver: self.admin.pubkey(),
            fallback: Some(PredictionFallback {
                resolver: self.fallback_admin.pubkey(),
                available_ts: 250,
                deadline_ts: Some(300),
            }),
            outcome_labels: (0..count).map(|i| format!("Candidate {i}")).collect(),
            question_hash: [1; 32],
            rules_hash: [2; 32],
            rules_uri: "ar://rules".into(),
            close_ts: 200,
            earliest_resolution_ts: Some(200),
            resolution_delay_seconds: 10,
            payout_per_contract: 1_000_000,
            price_tick: 10_000,
            quantity_lot: u64::from(count),
        }
    }

    /// Builds the `InitializeMultiOutcomeMarket` instruction.
    fn creation(&self, terms: MultiOutcomeTerms) -> Instruction {
        Instruction::new_with_bytes(
            outcomia::ID,
            &outcomia::instruction::InitializeMultiOutcomeMarket {
                market_id: self.id,
                terms,
                display_name: "Which candidate wins?".into(),
                collateral_symbol: "tUSDC".into(),
            }
            .data(),
            outcomia::accounts::InitializeMultiOutcomeMarket {
                authority: self.admin.pubkey(),
                admin_record: pda(ADMIN_SEED, &[self.admin.pubkey().as_ref()]),
                market: self.market_key(),
                collateral_mint: self.mint,
                vault_authority: pda(VAULT_AUTHORITY_SEED, &[self.market_key().as_ref()]),
                collateral_vault: self.reserve(),
                market_metadata: self.metadata(),
                token_program: anchor_spl::token::ID,
                system_program: system_program::ID,
            }
            .to_account_metas(None),
        )
    }

    /// Builds the `OpenMultiOutcomeMarket` or `CloseMultiOutcomeTrading` instruction.
    fn manage(&self, open: bool) -> Instruction {
        let data = if open {
            outcomia::instruction::OpenMultiOutcomeMarket {}.data()
        } else {
            outcomia::instruction::CloseMultiOutcomeTrading {}.data()
        };
        Instruction::new_with_bytes(
            outcomia::ID,
            &data,
            outcomia::accounts::ManageMultiOutcomeMarket {
                authority: self.admin.pubkey(),
                market: self.market_key(),
                admin_record: pda(ADMIN_SEED, &[self.admin.pubkey().as_ref()]),
            }
            .to_account_metas(None),
        )
    }

    /// Builds the `InitializeMultiOutcomePosition` instruction for a trader wallet.
    fn position_init(&self, user: &Pubkey) -> Instruction {
        Instruction::new_with_bytes(
            outcomia::ID,
            &outcomia::instruction::InitializeMultiOutcomePosition {}.data(),
            outcomia::accounts::InitializeMultiOutcomePosition {
                owner: *user,
                market: self.market_key(),
                position: self.position_key(user),
                system_program: system_program::ID,
            }
            .to_account_metas(None),
        )
    }

    /// Builds the `InitializeAssetBalance` instruction for shared custody asset tracking.
    fn balance_init(&self, user: &Pubkey) -> Instruction {
        Instruction::new_with_bytes(
            outcomia::ID,
            &outcomia::instruction::InitializeAssetBalance {}.data(),
            outcomia::accounts::InitializeAssetBalance {
                owner: *user,
                mint: self.mint,
                asset_balance: self.balance_key(user),
                vault_authority: pda(ASSET_AUTHORITY_SEED, &[self.mint.as_ref()]),
                asset_vault: self.global(),
                token_program: anchor_spl::token::ID,
                system_program: system_program::ID,
            }
            .to_account_metas(None),
        )
    }

    /// Builds the `DepositAsset` or `WithdrawAsset` instruction to move collateral between
    /// an external wallet token account and the internal shared `AssetBalance`.
    fn asset_transfer(
        &self,
        user: &Pubkey,
        wallet: Pubkey,
        amount: u64,
        withdraw: bool,
    ) -> Instruction {
        let data = if withdraw {
            outcomia::instruction::WithdrawAsset { amount }.data()
        } else {
            outcomia::instruction::DepositAsset { amount }.data()
        };
        Instruction::new_with_bytes(
            outcomia::ID,
            &data,
            outcomia::accounts::TransferAsset {
                owner: *user,
                mint: self.mint,
                asset_balance: self.balance_key(user),
                wallet_token: wallet,
                vault_authority: pda(ASSET_AUTHORITY_SEED, &[self.mint.as_ref()]),
                asset_vault: self.global(),
                token_program: anchor_spl::token::ID,
            }
            .to_account_metas(None),
        )
    }

    /// Builds the `MultiOutcomeCompleteSet` instruction:
    /// - `split = true`: locks `q * payout` collateral and mints `q` of all `N` outcome tokens.
    /// - `split = false`: burns `q` of all `N` outcome tokens and refunds `q * payout` collateral.
    fn complete(&self, user: &Pubkey, q: u64, split: bool) -> Instruction {
        Instruction::new_with_bytes(
            outcomia::ID,
            &outcomia::instruction::MultiOutcomeCompleteSet { quantity: q, split }.data(),
            outcomia::accounts::MultiOutcomeCustody {
                owner: *user,
                market: self.market_key(),
                position: self.position_key(user),
                mint: self.mint,
                asset_balance: self.balance_key(user),
                asset_authority: pda(ASSET_AUTHORITY_SEED, &[self.mint.as_ref()]),
                asset_vault: self.global(),
                market_authority: pda(VAULT_AUTHORITY_SEED, &[self.market_key().as_ref()]),
                market_vault: self.reserve(),
                token_program: anchor_spl::token::ID,
            }
            .to_account_metas(None),
        )
    }

    /// Builds the `InitializeMultiOutcomeBook` instruction to initialize the market's resting order book.
    fn init_book(&self, authority: &Pubkey) -> Instruction {
        Instruction::new_with_bytes(
            outcomia::ID,
            &outcomia::instruction::InitializeMultiOutcomeBook {}.data(),
            outcomia::accounts::InitializeMultiOutcomeBook {
                authority: *authority,
                admin_record: pda(ADMIN_SEED, &[authority.as_ref()]),
                market: self.market_key(),
                book: self.book_key(),
                system_program: system_program::ID,
            }
            .to_account_metas(None),
        )
    }

    /// Builds the `PlaceMultiOutcomeOrder` instruction to place a resting Bid or Ask order.
    fn place_order(
        &self,
        user: &Pubkey,
        outcome: OutcomeId,
        side: OrderSide,
        price: u64,
        quantity: u64,
        order_id: u64,
    ) -> Instruction {
        let (previous, next) = self.insertion(outcome, side, price, order_id);
        Instruction::new_with_bytes(
            outcomia::ID,
            &outcomia::instruction::PlaceMultiOutcomeOrder {
                outcome,
                side,
                price,
                quantity,
                order_id,
            }
            .data(),
            outcomia::accounts::PlaceMultiOutcomeOrder {
                owner: *user,
                market: self.market_key(),
                book: self.book_key(),
                cash: self.balance_key(user),
                position: self.position_key(user),
                order: self.order_key(order_id),
                system_program: system_program::ID,
                previous,
                next,
            }
            .to_account_metas(None),
        )
    }

    /// Builds the `CancelMultiOutcomeOrder` instruction to cancel an existing resting order.
    fn cancel_order(&self, user: &Pubkey, order_id: u64) -> Instruction {
        let o = self.order(order_id);
        Instruction::new_with_bytes(
            outcomia::ID,
            &outcomia::instruction::CancelMultiOutcomeOrder {}.data(),
            outcomia::accounts::CancelMultiOutcomeOrder {
                owner: *user,
                market: self.market_key(),
                book: self.book_key(),
                order: self.order_key(order_id),
                cash: self.balance_key(user),
                position: self.position_key(user),
                previous: o.previous,
                next: o.next,
            }
            .to_account_metas(None),
        )
    }

    /// Builds the `MatchMultiOutcomeOrder` instruction for an atomic FIFO match against resting maker.
    fn match_order(
        &self,
        taker: &Pubkey,
        maker: &Pubkey,
        maker_order_id: u64,
        outcome: OutcomeId,
        taker_side: OrderSide,
        limit_price: u64,
        quantity: u64,
        expected_fee_bps: u16,
    ) -> Instruction {
        Instruction::new_with_bytes(
            outcomia::ID,
            &outcomia::instruction::MatchMultiOutcomeOrder {
                outcome,
                taker_side,
                limit_price,
                quantity,
                expected_fee_bps,
            }
            .data(),
            outcomia::accounts::MatchMultiOutcomeOrder {
                taker: *taker,
                market: self.market_key(),
                book: self.book_key(),
                protocol_config: self.config_key(),
                maker_order: self.order_key(maker_order_id),
                maker_cash: self.balance_key(maker),
                maker_position: self.position_key(maker),
                taker_cash: self.balance_key(taker),
                taker_position: self.position_key(taker),
                next: self.order(maker_order_id).next,
            }
            .to_account_metas(None),
        )
    }

    /// Builds the `WithdrawMultiOutcomeFees` instruction for super-admin fee withdrawal.
    fn withdraw_fees(&self, amount: u64) -> Instruction {
        Instruction::new_with_bytes(
            outcomia::ID,
            &outcomia::instruction::WithdrawMultiOutcomeFees { amount }.data(),
            outcomia::accounts::WithdrawMultiOutcomeFees {
                super_admin: self.admin.pubkey(),
                protocol_config: self.config_key(),
                dispute_config: pda(DISPUTE_CONFIG_SEED, &[]),
                market: self.market_key(),
                book: self.book_key(),
                mint: self.mint,
                destination: self.wallet_treasury,
                vault_authority: pda(ASSET_AUTHORITY_SEED, &[self.mint.as_ref()]),
                asset_vault: self.global(),
                token_program: anchor_spl::token::ID,
            }
            .to_account_metas(None),
        )
    }

    /// Builds the `ProposeMultiOutcome` instruction to submit a resolver outcome proposal.
    fn propose(
        &self,
        resolver: &Pubkey,
        outcome: MultiOutcomeResolution,
        evidence_uri: String,
        evidence_hash: [u8; 32],
        correction: bool,
    ) -> Instruction {
        Instruction::new_with_bytes(
            outcomia::ID,
            &outcomia::instruction::ProposeMultiOutcome {
                outcome,
                evidence_uri,
                evidence_hash,
                correction,
            }
            .data(),
            outcomia::accounts::ResolveMultiOutcome {
                resolver: *resolver,
                market: self.market_key(),
                admin_record: pda(ADMIN_SEED, &[resolver.as_ref()]),
                dispute_config: pda(DISPUTE_CONFIG_SEED, &[]),
                dispute: pda(MARKET_DISPUTE_SEED, &[self.market_key().as_ref()]),
                system_program: anchor_lang::solana_program::system_program::ID,
            }
            .to_account_metas(None),
        )
    }

    /// Builds the `AdvanceMultiOutcome` instruction for clock/phase advancement:
    /// - 0: Freeze trading at cutoff timestamp.
    /// - 1: Activate fallback resolver window.
    /// - 2: Finalize mature proposal after review delay.
    /// - 3: Finalize Invalid timeout when fallback deadline passes.
    fn advance(&self, action: u8) -> Instruction {
        Instruction::new_with_bytes(
            outcomia::ID,
            &outcomia::instruction::AdvanceMultiOutcome { action }.data(),
            outcomia::accounts::AdvanceMultiOutcome {
                market: self.market_key(),
                dispute: pda(MARKET_DISPUTE_SEED, &[self.market_key().as_ref()]),
            }
            .to_account_metas(None),
        )
    }

    /// Builds the `RedeemMultiOutcome` instruction to burn winning or Invalid contracts for collateral.
    fn redeem(&self, user: &Pubkey, quantities: [u64; 8]) -> Instruction {
        Instruction::new_with_bytes(
            outcomia::ID,
            &outcomia::instruction::RedeemMultiOutcome { quantities }.data(),
            outcomia::accounts::MultiOutcomeCustody {
                owner: *user,
                market: self.market_key(),
                position: self.position_key(user),
                mint: self.mint,
                asset_balance: self.balance_key(user),
                asset_authority: pda(ASSET_AUTHORITY_SEED, &[self.mint.as_ref()]),
                asset_vault: self.global(),
                market_authority: pda(VAULT_AUTHORITY_SEED, &[self.market_key().as_ref()]),
                market_vault: self.reserve(),
                token_program: anchor_spl::token::ID,
            }
            .to_account_metas(None),
        )
    }

    /// Constructs and signs a VersionedTransaction matching the instruction's signer requirements.
    fn transaction(&self, ix: Instruction) -> VersionedTransaction {
        self.transaction_many(&[ix])
    }

    fn transaction_many(&self, instructions: &[Instruction]) -> VersionedTransaction {
        let payer = if let Some(first_signer) = instructions
            .iter()
            .flat_map(|ix| &ix.accounts)
            .find(|m| m.is_signer)
        {
            first_signer.pubkey
        } else {
            self.admin.pubkey()
        };
        let msg =
            Message::new_with_blockhash(instructions, Some(&payer), &self.svm.latest_blockhash());
        let keys = &msg.account_keys[..usize::from(msg.header.num_required_signatures)];
        let signers: Vec<_> = [
            &self.admin,
            &self.fallback_admin,
            &self.owner,
            &self.taker,
            &self.attacker,
        ]
        .into_iter()
        .filter(|s| keys.contains(&s.pubkey()))
        .collect();
        VersionedTransaction::try_new(VersionedMessage::Legacy(msg), &signers).expect("sign")
    }

    /// Dispatches an instruction to LiteSVM with a refreshed blockhash.
    fn send(&mut self, ix: Instruction) -> TransactionResult {
        self.svm.expire_blockhash();
        let tx = self.transaction(ix);
        self.svm.send_transaction(tx)
    }

    /// Deserializes an on-chain account from LiteSVM by its public key.
    fn read<T: AccountDeserialize>(&self, key: Pubkey) -> T {
        T::try_deserialize(&mut self.svm.get_account(&key).expect("account").data.as_slice())
            .expect("decode")
    }

    /// Reads the current state of the market account.
    fn market(&self) -> MultiOutcomeMarket {
        self.read(self.market_key())
    }

    /// Reads the current state of the order book account.
    fn book(&self) -> MultiOutcomeBook {
        self.read(self.book_key())
    }

    fn insertion(
        &self,
        outcome: OutcomeId,
        side: OrderSide,
        price: u64,
        id: u64,
    ) -> (Option<Pubkey>, Option<Pubkey>) {
        let book = self.book();
        let slot = outcomia::multi_outcome_trading::slot(outcome, side);
        let mut next = book.heads[slot].map(|r| r.order);
        let mut previous = None;
        while let Some(key) = next {
            let o: MultiOutcomeOrder = self.read(key);
            let before = if price == o.price {
                id < o.order_id
            } else if side == OrderSide::Bid {
                price > o.price
            } else {
                price < o.price
            };
            if before {
                break;
            }
            previous = Some(key);
            next = o.next;
        }
        (previous, next)
    }

    /// Reads the current state of a resting order account.
    fn order(&self, order_id: u64) -> MultiOutcomeOrder {
        self.read(self.order_key(order_id))
    }

    /// Reads the current state of a trader's multi-outcome position account.
    fn position(&self, user: &Pubkey) -> MultiOutcomePosition {
        self.read(self.position_key(user))
    }

    /// Reads the current state of a trader's shared custody asset balance account.
    fn balance(&self, user: &Pubkey) -> AssetBalance {
        self.read(self.balance_key(user))
    }

    /// Unpacks the balance of an SPL token account.
    fn tokens(&self, key: Pubkey) -> u64 {
        TokenAccount::unpack(&self.svm.get_account(&key).expect("token").data)
            .expect("unpack")
            .amount
    }

    /// Standard bootstrap helper: initializes market, initializes book, opens market,
    /// initializes position and balance accounts for `owner` and `taker`, and deposits 20 tokens each.
    fn setup_active_market(&mut self, count: u8) {
        let admin_key = self.admin.pubkey();
        let owner_key = self.owner.pubkey();
        let taker_key = self.taker.pubkey();
        let wallet_owner = self.wallet_owner;
        let wallet_taker = self.wallet_taker;

        self.send(self.creation(self.terms(count)))
            .expect("create market");
        self.send(self.init_book(&admin_key)).expect("init book");
        self.send(self.manage(true)).expect("open market");

        // Set up owner accounts and initial deposit (20_000_000 atoms = 20 USDC)
        self.send(self.position_init(&owner_key))
            .expect("init owner pos");
        self.send(self.balance_init(&owner_key))
            .expect("init owner bal");
        self.send(self.asset_transfer(&owner_key, wallet_owner, 20_000_000, false))
            .expect("deposit owner");

        // Set up taker accounts and initial deposit (20_000_000 atoms = 20 USDC)
        self.send(self.position_init(&taker_key))
            .expect("init taker pos");
        self.send(self.balance_init(&taker_key))
            .expect("init taker bal");
        self.send(self.asset_transfer(&taker_key, wallet_taker, 20_000_000, false))
            .expect("deposit taker");
    }

    /// Asserts that an instruction fails and verifies that the error log contains `code`.
    fn reject(&mut self, ix: Instruction, code: Option<&str>) {
        let failure = self.send(ix).expect_err("must reject");
        if let Some(code) = code {
            assert!(
                failure
                    .meta
                    .logs
                    .iter()
                    .any(|l| l.contains(&format!("Error Code: {code}"))),
                "expected error code {code}, got logs: {:?}",
                failure.meta.logs
            );
        }
    }
}

// ============================================================================
// Integration Tests
// ============================================================================

/// Tests `InitializeMultiOutcomeBook`:
/// - Rejects non-admin wallets (missing `AdminRecord` fails closed).
/// - Rejects disabled administrators (`AdminDisabled`).
/// - Successful initialization by an active-admin creator creates a zeroed book root.
/// - Duplicate initialization fails (PDA collision prevented by `init`).
#[test]
fn multi_outcome_book_initialization_and_access_control() {
    let mut f = Fixture::new();
    let terms = f.terms(3);
    f.send(f.creation(terms)).expect("create market");

    let attacker_key = f.attacker.pubkey();
    let admin_key = f.admin.pubkey();

    // 1. Attacker without an admin record is rejected
    f.reject(f.init_book(&attacker_key), Some("AccountNotInitialized"));

    // 2. Disabled administrator is rejected
    let attacker_admin_key = pda(ADMIN_SEED, &[attacker_key.as_ref()]);
    let bump = Pubkey::find_program_address(&[ADMIN_SEED, attacker_key.as_ref()], &outcomia::ID).1;
    store(
        &mut f.svm,
        attacker_admin_key,
        &AdminRecord {
            authority: attacker_key,
            added_by: admin_key,
            status: AdminStatus::Disabled,
            bump,
        },
    );
    f.reject(f.init_book(&attacker_key), Some("AdminDisabled"));

    // 3. Active-admin creator initializes the book root
    let res = f.send(f.init_book(&admin_key));
    res.expect("init book");

    let book = f.book();
    assert_eq!(book.market, f.market_key());
    assert_eq!(book.authority, f.admin.pubkey());
    assert_eq!(book.next_order_id, 1);
    assert_eq!(book.accrued_collateral_fees, 0);
    assert!(book.open_order_count == 0);

    // 4. Duplicate book initialization cannot overwrite or reset existing counters
    f.reject(f.init_book(&admin_key), None);
}

/// Tests resting order placement (`PlaceMultiOutcomeOrder`) for both Bids and Asks:
/// - **Bid**: Locks `price * quantity` collateral atoms from free cash into locked cash.
/// - **Ask**: Locks `quantity` outcome contracts from free position into locked position.
/// - Verifies state updates on `MultiOutcomeOrder`, `MultiOutcomeBook`, and event emission.
#[test]
fn place_bid_and_ask_orders_and_verify_locks() {
    let mut f = Fixture::new();
    f.setup_active_market(3);

    let owner_key = f.owner.pubkey();
    let taker_key = f.taker.pubkey();
    let outcome0 = OutcomeId::new(0, 3).unwrap();
    let price_bid = 400_000; // 0.40 collateral per contract
    let quantity_lot = 3; // multiple of quantity lot (3)

    // 1. Owner places a Bid for Outcome 0 at 400_000 for quantity 3:
    // Total lock required = 400_000 * 3 = 1_200_000 atoms
    let bid_ix = f.place_order(
        &owner_key,
        outcome0,
        OrderSide::Bid,
        price_bid,
        quantity_lot,
        1,
    );
    let res = f.send(bid_ix);
    res.as_ref().expect("place bid");

    // Verify order placement event
    let ev = single_event::<outcomia::MultiOutcomeOrderEvent>(&res);
    assert_eq!(ev.outcome, outcome0);
    assert_eq!(ev.side, OrderSide::Bid);
    assert_eq!(ev.price, price_bid);
    assert_eq!(ev.quantity, quantity_lot);
    assert_eq!(ev.status, OrderStatus::Open);

    // Verify cash balance delta: free decreased by 1_200_000, locked increased by 1_200_000
    let bal = f.balance(&owner_key);
    assert_eq!(bal.locked, 1_200_000);
    assert_eq!(bal.free, 20_000_000 - 1_200_000);

    // Verify resting order account fields
    let order = f.order(1);
    assert_eq!(order.order_id, 1);
    assert_eq!(order.outcome, outcome0);
    assert_eq!(order.side, OrderSide::Bid);
    assert_eq!(order.remaining_quantity, quantity_lot);
    assert_eq!(order.locked_amount, 1_200_000);
    assert_eq!(order.status, OrderStatus::Open);

    // Verify book summary reference and sequential order ID increment
    let book = f.book();
    assert_eq!(book.next_order_id, 2);
    assert_eq!(book.open_order_count, 1);
    assert_eq!(book.heads[0].unwrap().order_id, 1);
    assert_eq!(book.heads[0].unwrap().price, price_bid);

    // 2. Counterparty (taker) splits 6 complete sets to acquire outcome tokens
    f.send(f.complete(&taker_key, 6, true))
        .expect("split complete set");
    let pos = f.position(&taker_key);
    assert_eq!(pos.free[0], 6);
    assert_eq!(pos.free[1], 6);
    assert_eq!(pos.free[2], 6);

    // 3. Taker places an Ask for Outcome 0 at 600_000 for quantity 3:
    // Requires locking 3 Outcome 0 contracts (not cash)
    let price_ask = 600_000;
    let ask_ix = f.place_order(
        &taker_key,
        outcome0,
        OrderSide::Ask,
        price_ask,
        quantity_lot,
        2,
    );
    let res = f.send(ask_ix);
    res.as_ref().expect("place ask");

    // Verify position delta: free decreased from 6 to 3, locked increased from 0 to 3
    let pos_after = f.position(&taker_key);
    assert_eq!(pos_after.free[0], 3);
    assert_eq!(pos_after.locked[0], 3);

    // Verify order fields for Ask
    let order2 = f.order(2);
    assert_eq!(order2.order_id, 2);
    assert_eq!(order2.side, OrderSide::Ask);
    assert_eq!(order2.remaining_quantity, quantity_lot);
    assert_eq!(order2.locked_amount, 3);

    let book = f.book();
    assert_eq!(book.next_order_id, 3);
    assert_eq!(book.open_order_count, 2);
}

/// Tests validation constraints on resting order placement:
/// - Resting orders cannot cross existing opposite-side best prices (`InvalidPrice`).
/// - Order ID must strictly equal `book.next_order_id` (`InvalidOrderId`).
/// - Price must be an exact multiple of `price_tick` (`InvalidMultiOutcomePrice`).
/// - Quantity must be an exact multiple of `quantity_lot` (`InvalidMultiOutcomeLot`).
/// - Price cannot equal or exceed `payout_per_contract` (`InvalidMultiOutcomePrice`).
#[test]
fn place_order_rejects_crossing_spread_and_invalid_inputs() {
    let mut f = Fixture::new();
    f.setup_active_market(3);

    let owner_key = f.owner.pubkey();
    let taker_key = f.taker.pubkey();
    let outcome0 = OutcomeId::new(0, 3).unwrap();

    // Seed book with a resting Bid at 500_000
    f.send(f.place_order(&owner_key, outcome0, OrderSide::Bid, 500_000, 3, 1))
        .expect("resting bid");

    // Fund taker with outcome tokens
    f.send(f.complete(&taker_key, 6, true)).expect("split");

    // 1. Placing an Ask at or below resting Bid (<= 500_000) crosses the spread and must be rejected
    f.reject(
        f.place_order(&taker_key, outcome0, OrderSide::Ask, 500_000, 3, 2),
        Some("InvalidPrice"),
    );
    f.reject(
        f.place_order(&taker_key, outcome0, OrderSide::Ask, 400_000, 3, 2),
        Some("InvalidPrice"),
    );

    // 2. Skipping the next sequential order ID is rejected
    f.reject(
        f.place_order(&taker_key, outcome0, OrderSide::Ask, 600_000, 3, 99),
        Some("InvalidOrderId"),
    );

    // 3. Off-tick price (605_000 is not a multiple of price_tick 10_000) is rejected
    f.reject(
        f.place_order(&taker_key, outcome0, OrderSide::Ask, 605_000, 3, 2),
        Some("InvalidMultiOutcomePrice"),
    );

    // 4. Off-lot quantity (4 is not a multiple of quantity_lot 3) is rejected
    f.reject(
        f.place_order(&taker_key, outcome0, OrderSide::Ask, 600_000, 4, 2),
        Some("InvalidMultiOutcomeLot"),
    );

    // 5. Price equal to or greater than face payout (1_000_000) is economically irrational and rejected
    f.reject(
        f.place_order(&taker_key, outcome0, OrderSide::Ask, 1_000_000, 3, 2),
        Some("InvalidMultiOutcomePrice"),
    );
}

/// Tests `CancelMultiOutcomeOrder`:
/// - Canceling a Bid refunds locked cash back to free cash.
/// - Canceling an Ask refunds locked contracts back to free position.
/// - Non-owners cannot cancel other users' orders (`UnauthorizedSharedOrderOwner`).
/// - Replaying a cancellation is rejected.
/// - Invariant: cancellation remains available after the market is Frozen or Resolved.
#[test]
fn cancel_bid_and_ask_orders_refunds_escrow_correctly() {
    let mut f = Fixture::new();
    f.setup_active_market(3);

    let owner_key = f.owner.pubkey();
    let attacker_key = f.attacker.pubkey();
    let taker_key = f.taker.pubkey();
    let outcome0 = OutcomeId::new(0, 3).unwrap();

    // 1. Owner places a Bid locking 1_200_000 cash
    f.send(f.place_order(&owner_key, outcome0, OrderSide::Bid, 400_000, 3, 1))
        .expect("bid");

    // Initialize attacker accounts to verify signed authorization check
    f.send(f.balance_init(&attacker_key))
        .expect("init attacker bal");
    f.send(f.position_init(&attacker_key))
        .expect("init attacker pos");

    // 2. Attacker cannot cancel owner's order
    f.reject(
        f.cancel_order(&attacker_key, 1),
        Some("UnauthorizedSharedOrderOwner"),
    );

    // 3. Owner cancels order: verify locked cash is fully refunded to free cash
    let res = f.send(f.cancel_order(&owner_key, 1));
    res.as_ref().expect("cancel bid");
    let ev = single_event::<outcomia::MultiOutcomeOrderEvent>(&res);
    assert_eq!(ev.status, OrderStatus::Canceled);

    let bal = f.balance(&owner_key);
    assert_eq!(bal.locked, 0);
    assert_eq!(bal.free, 20_000_000);

    let order = f.order(1);
    assert_eq!(order.status, OrderStatus::Canceled);
    assert_eq!(order.remaining_quantity, 0);
    assert_eq!(order.locked_amount, 0);
    assert!(f.book().open_order_count == 0);

    // 4. Replay of cancellation fails
    f.reject(
        f.cancel_order(&owner_key, 1),
        Some("InvalidMultiOutcomeBook"),
    );

    // 5. Taker places Ask order locking 3 outcome contracts
    f.send(f.complete(&taker_key, 3, true)).expect("split");
    f.send(f.place_order(&taker_key, outcome0, OrderSide::Ask, 600_000, 3, 2))
        .expect("ask");

    let pos = f.position(&taker_key);
    assert_eq!(pos.free[0], 0);
    assert_eq!(pos.locked[0], 3);

    // Advance clock past cutoff (200) and freeze market
    let mut clock = f.svm.get_sysvar::<Clock>();
    clock.unix_timestamp = 200;
    f.svm.set_sysvar(&clock);
    f.send(f.advance(0)).expect("freeze market");
    assert_eq!(f.market().status, PredictionStatus::Frozen);

    // 6. Invariant: order owners can ALWAYS cancel resting orders even when trading is frozen
    f.send(f.cancel_order(&taker_key, 2))
        .expect("cancel while frozen");
    let pos_after = f.position(&taker_key);
    assert_eq!(pos_after.free[0], 3);
    assert_eq!(pos_after.locked[0], 0);

    // 7. Finished orders close to their owner, and only to their owner.
    let close = |f: &Fixture, id: u64, owner: Pubkey| {
        Instruction::new_with_bytes(
            outcomia::ID,
            &outcomia::instruction::CloseFinishedMultiOutcomeOrder {}.data(),
            outcomia::accounts::CloseFinishedMultiOutcomeOrder {
                order: f.order_key(id),
                owner,
            }
            .to_account_metas(None),
        )
    };
    f.reject(close(&f, 1, attacker_key), Some("UnauthorizedOrderOwner"));
    let rent = f.svm.get_account(&f.order_key(1)).unwrap().lamports;
    let before = f.svm.get_account(&owner_key).unwrap().lamports;
    f.send(close(&f, 1, owner_key)).expect("close order 1");
    assert!(f
        .svm
        .get_account(&f.order_key(1))
        .is_none_or(|a| a.lamports == 0));
    assert_eq!(
        f.svm.get_account(&owner_key).unwrap().lamports,
        before + rent
    );
    f.send(close(&f, 2, taker_key)).expect("close order 2");
}

/// An open multi-outcome order can't be closed.
#[test]
fn open_multi_outcome_order_cannot_be_closed() {
    let mut f = Fixture::new();
    f.setup_active_market(3);
    let owner_key = f.owner.pubkey();
    let outcome0 = OutcomeId::new(0, 3).unwrap();
    f.send(f.place_order(&owner_key, outcome0, OrderSide::Bid, 400_000, 3, 1))
        .expect("bid");
    f.reject(
        Instruction::new_with_bytes(
            outcomia::ID,
            &outcomia::instruction::CloseFinishedMultiOutcomeOrder {}.data(),
            outcomia::accounts::CloseFinishedMultiOutcomeOrder {
                order: f.order_key(1),
                owner: owner_key,
            }
            .to_account_metas(None),
        ),
        Some("OrderStillOpen"),
    );
}

/// Tests `MatchMultiOutcomeOrder` (Bid taker vs Ask maker):
/// - Executes at maker price (400_000), NOT taker limit (450_000).
/// - Charges quote-denominated protocol taker fee (100 bps = 24_000 atoms).
/// - Maker receives 2_400_000 cash; taker receives 6 outcome contracts.
/// - Maker order is fully filled and purged from the order book.
/// - Book `accrued_collateral_fees` is updated.
#[test]
fn match_bid_taker_against_resting_ask_maker_with_fee_accrual() {
    let mut f = Fixture::new();
    f.setup_active_market(3);

    let owner_key = f.owner.pubkey();
    let taker_key = f.taker.pubkey();
    let outcome1 = OutcomeId::new(1, 3).unwrap();

    // 1. Maker (owner) splits 6 complete sets and rests an Ask for Outcome 1 at 400_000 for quantity 6
    f.send(f.complete(&owner_key, 6, true)).expect("split");
    f.send(f.place_order(&owner_key, outcome1, OrderSide::Ask, 400_000, 6, 1))
        .expect("maker ask");

    let maker_pos_before = f.position(&owner_key);
    assert_eq!(maker_pos_before.locked[1], 6);
    let maker_cash_before = f.balance(&owner_key).free;
    let taker_cash_before = f.balance(&taker_key).free;

    // 2. Taker sends a Bid match for 6 contracts at limit price 450_000 (with expected fee 100 bps):
    // Execution price = maker price 400_000
    // Gross cost = 6 * 400_000 = 2_400_000 atoms
    // Protocol fee = 1% (100 bps) of 2_400_000 = 24_000 atoms
    let match_ix = f.match_order(
        &taker_key,
        &owner_key,
        1,
        outcome1,
        OrderSide::Bid,
        450_000,
        6,
        100,
    );
    let res = f.send(match_ix);
    res.as_ref().expect("match fill");

    // Verify fill event parameters
    let ev = single_event::<outcomia::MultiOutcomeFillEvent>(&res);
    assert_eq!(ev.outcome, outcome1);
    assert_eq!(ev.taker_side, OrderSide::Bid);
    assert_eq!(ev.price, 400_000);
    assert_eq!(ev.quantity, 6);
    assert_eq!(ev.collateral_atoms, 2_400_000);
    assert_eq!(ev.fee_atoms, 24_000);

    // 3. Taker paid cost + fee
    let taker_cash_after = f.balance(&taker_key).free;
    assert_eq!(taker_cash_after, taker_cash_before - (2_400_000 + 24_000));
    // Taker received 6 Outcome 1 contracts in free balance
    assert_eq!(f.position(&taker_key).free[1], 6);

    // 4. Maker received exact notional (no fee debited from maker)
    let maker_cash_after = f.balance(&owner_key).free;
    assert_eq!(maker_cash_after, maker_cash_before + 2_400_000);
    // Maker locked contracts debited
    assert_eq!(f.position(&owner_key).locked[1], 0);

    // 5. Maker order is completely filled and removed from book queue
    let order = f.order(1);
    assert_eq!(order.status, OrderStatus::Filled);
    assert_eq!(order.remaining_quantity, 0);
    assert_eq!(order.locked_amount, 0);
    assert!(f.book().open_order_count == 0);

    // 6. Fee accumulator in book records fee revenue
    assert_eq!(f.book().accrued_collateral_fees, 24_000);
}

/// Tests partial fill matching (Ask taker vs resting Bid maker):
/// - Maker rests Bid for 6 contracts; Taker matches 3 contracts.
/// - Maker order remains `Open` with remaining quantity 3 and remaining locked cash 1_500_000.
/// - Taker receives net proceeds after fee deduction: `cost - fee = 1_500_000 - 15_000 = 1_485_000`.
/// - Order reference is preserved in `book.orders`.
#[test]
fn match_ask_taker_against_resting_bid_maker_partial_fill() {
    let mut f = Fixture::new();
    f.setup_active_market(3);

    let owner_key = f.owner.pubkey();
    let taker_key = f.taker.pubkey();
    let outcome2 = OutcomeId::new(2, 3).unwrap();

    // 1. Maker rests Bid on Outcome 2 at 500_000 for quantity 6 (locks 3_000_000 cash)
    f.send(f.place_order(&owner_key, outcome2, OrderSide::Bid, 500_000, 6, 1))
        .expect("maker bid");

    // 2. Taker splits complete sets to obtain Outcome 2 contracts
    f.send(f.complete(&taker_key, 6, true)).expect("split");

    let taker_cash_before = f.balance(&taker_key).free;
    let maker_cash_before = f.balance(&owner_key).locked;

    // 3. Taker matches 3 contracts:
    // Cost = 3 * 500_000 = 1_500_000 atoms
    // Fee = 100 bps of 1_500_000 = 15_000 atoms
    // Taker net proceeds = 1_500_000 - 15_000 = 1_485_000 atoms
    let match_ix = f.match_order(
        &taker_key,
        &owner_key,
        1,
        outcome2,
        OrderSide::Ask,
        500_000,
        3,
        100,
    );
    f.send(match_ix).expect("partial match fill");

    // 4. Verify balances
    assert_eq!(f.balance(&taker_key).free, taker_cash_before + 1_485_000);
    assert_eq!(f.position(&taker_key).free[2], 3); // 6 - 3 = 3

    assert_eq!(f.balance(&owner_key).locked, maker_cash_before - 1_500_000);
    assert_eq!(f.position(&owner_key).free[2], 3);

    // 5. Resting order remains Open with updated remainder
    let order = f.order(1);
    assert_eq!(order.status, OrderStatus::Open);
    assert_eq!(order.remaining_quantity, 3);
    assert_eq!(order.locked_amount, 1_500_000);

    let book = f.book();
    assert_eq!(book.open_order_count, 1);
    assert_eq!(book.accrued_collateral_fees, 15_000);
}

/// Tests price-time (FIFO) priority enforcement:
/// - Three resting maker bids: Order 1 @ 400_000, Order 2 @ 450_000, Order 3 @ 450_000.
/// - Order 2 is best price (450_000) and FIFO head.
/// - Matching Order 1 is rejected (`MakerNotAtBestPrice`).
/// - Matching Order 3 is rejected (`MakerNotFifoHead`).
/// - Matching Order 2 succeeds, after which Order 3 becomes the new FIFO head.
#[test]
fn match_enforces_price_and_fifo_head_priority() {
    let mut f = Fixture::new();
    f.setup_active_market(3);

    let owner_key = f.owner.pubkey();
    let admin_key = f.admin.pubkey();
    let taker_key = f.taker.pubkey();
    let outcome0 = OutcomeId::new(0, 3).unwrap();

    // 1. Order 1: Owner Bid at 400_000
    f.send(f.place_order(&owner_key, outcome0, OrderSide::Bid, 400_000, 3, 1))
        .expect("bid 1");

    // Set up admin as a trader to place Order 2
    f.send(f.position_init(&admin_key)).expect("admin pos");
    f.send(f.balance_init(&admin_key)).expect("admin bal");

    let mut data = vec![0; TokenAccount::LEN];
    TokenAccount::pack(
        TokenAccount {
            mint: f.mint,
            owner: admin_key,
            amount: 50_000_000,
            delegate: None.into(),
            state: AccountState::Initialized,
            is_native: None.into(),
            delegated_amount: 0,
            close_authority: None.into(),
        },
        &mut data,
    )
    .expect("pack admin wallet");
    f.svm
        .set_account(
            f.wallet_admin,
            Account {
                lamports: f.svm.minimum_balance_for_rent_exemption(data.len()),
                data,
                owner: anchor_spl::token::ID,
                executable: false,
                rent_epoch: 0,
            },
        )
        .expect("store admin wallet");
    let wallet_admin = f.wallet_admin;
    f.send(f.asset_transfer(&admin_key, wallet_admin, 10_000_000, false))
        .expect("deposit admin");

    // 2. Order 2: Admin Bid at 450_000 (superior price)
    f.send(f.place_order(&admin_key, outcome0, OrderSide::Bid, 450_000, 3, 2))
        .expect("bid 2");

    // 3. Order 3: Owner Bid at 450_000 (same price, but arrived later)
    f.send(f.place_order(&owner_key, outcome0, OrderSide::Bid, 450_000, 3, 3))
        .expect("bid 3");

    // Fund taker with outcome tokens
    f.send(f.complete(&taker_key, 6, true)).expect("split");

    // 4. Priority Check: matching Order 1 (price 400_000) fails because Order 2 offers 450_000
    f.reject(
        f.match_order(
            &taker_key,
            &owner_key,
            1,
            outcome0,
            OrderSide::Ask,
            400_000,
            3,
            100,
        ),
        Some("MakerNotAtBestPrice"),
    );

    // 5. FIFO Check: matching Order 3 (price 450_000) fails because Order 2 has FIFO precedence
    f.reject(
        f.match_order(
            &taker_key,
            &owner_key,
            3,
            outcome0,
            OrderSide::Ask,
            450_000,
            3,
            100,
        ),
        Some("MakerNotFifoHead"),
    );

    // 6. Matching Order 2 (best price and FIFO head) succeeds!
    f.send(f.match_order(
        &taker_key,
        &admin_key,
        2,
        outcome0,
        OrderSide::Ask,
        450_000,
        3,
        100,
    ))
    .expect("match best fifo head");

    // 7. After Order 2 is filled, Order 3 becomes the next valid FIFO head at 450_000
    f.send(f.match_order(
        &taker_key,
        &owner_key,
        3,
        outcome0,
        OrderSide::Ask,
        450_000,
        3,
        100,
    ))
    .expect("match next fifo head");
}

/// Tests self-trade rejection and fee quote validation:
/// - Rejects matching against oneself (duplicate mutable account check).
/// - Rejects trades where the client's expected fee does not match protocol config (`MultiOutcomeFeeQuoteChanged`).
#[test]
fn match_rejects_self_trade_and_stale_fee_quote() {
    let mut f = Fixture::new();
    f.setup_active_market(3);

    let owner_key = f.owner.pubkey();
    let taker_key = f.taker.pubkey();
    let outcome0 = OutcomeId::new(0, 3).unwrap();

    f.send(f.place_order(&owner_key, outcome0, OrderSide::Bid, 400_000, 3, 1))
        .expect("bid");

    // 1. Taker attempting to trade against their own order is rejected at account validation level
    f.reject(
        f.match_order(
            &owner_key,
            &owner_key,
            1,
            outcome0,
            OrderSide::Ask,
            400_000,
            3,
            100,
        ),
        Some("ConstraintDuplicateMutableAccount"),
    );

    // 2. Stale fee quote: protocol fee is 100 bps (1%), but taker signed expected fee of 50 bps
    f.send(f.complete(&taker_key, 3, true)).expect("split");
    f.reject(
        f.match_order(
            &taker_key,
            &owner_key,
            1,
            outcome0,
            OrderSide::Ask,
            400_000,
            3,
            50,
        ),
        Some("MultiOutcomeFeeQuoteChanged"),
    );
}

/// Tests `WithdrawMultiOutcomeFees`:
/// - Rejects non-super-admin callers (`UnauthorizedAdmin`).
/// - Super-admin transfers accumulated trading fees from global asset vault to treasury wallet.
/// - Fee counter resets without mutating trader positions or market reserve.
#[test]
fn super_admin_withdraws_accrued_trading_fees() {
    let mut f = Fixture::new();
    f.setup_active_market(3);

    let owner_key = f.owner.pubkey();
    let attacker_key = f.attacker.pubkey();
    let taker_key = f.taker.pubkey();
    let outcome0 = OutcomeId::new(0, 3).unwrap();

    // Generate trading fee revenue: 3 contracts @ 400_000 * 100 bps = 12_000 fee atoms
    f.send(f.complete(&owner_key, 3, true)).expect("split");
    f.send(f.place_order(&owner_key, outcome0, OrderSide::Ask, 400_000, 3, 1))
        .expect("ask");
    f.send(f.match_order(
        &taker_key,
        &owner_key,
        1,
        outcome0,
        OrderSide::Bid,
        450_000,
        3,
        100,
    ))
    .expect("match");
    assert_eq!(f.book().accrued_collateral_fees, 12_000);

    // 1. Attacker is rejected
    let mut attacker_ix = f.withdraw_fees(12_000);
    attacker_ix.accounts[0].pubkey = attacker_key;
    f.reject(attacker_ix, Some("UnauthorizedAdmin"));

    // 2. Not even the super admin can pay fees to their own account.
    let mut own = f.withdraw_fees(12_000);
    own.accounts[6].pubkey = f.wallet_admin;
    f.reject(own, Some("ConstraintTokenOwner"));

    // 3. The super admin withdraws part to the treasury.
    let res = f.send(f.withdraw_fees(5_000));
    res.as_ref().expect("withdraw fees");
    let ev = single_event::<outcomia::MultiOutcomeFeeWithdrawnEvent>(&res);
    assert_eq!(ev.amount, 5_000);
    assert_eq!(ev.authority, f.admin.pubkey());

    // 4. Anyone sweeps the rest, only to the treasury.
    let sweep = |destination: Pubkey| {
        Instruction::new_with_bytes(
            outcomia::ID,
            &outcomia::instruction::SweepMultiOutcomeFees {}.data(),
            outcomia::accounts::SweepMultiOutcomeFees {
                dispute_config: pda(DISPUTE_CONFIG_SEED, &[]),
                market: f.market_key(),
                book: f.book_key(),
                mint: f.mint,
                destination,
                vault_authority: pda(ASSET_AUTHORITY_SEED, &[f.mint.as_ref()]),
                asset_vault: f.global(),
                token_program: anchor_spl::token::ID,
            }
            .to_account_metas(None),
        )
    };
    let wrong = sweep(f.wallet_taker);
    let right = sweep(f.wallet_treasury);
    f.reject(wrong, Some("ConstraintTokenOwner"));
    let res = f.send(right.clone());
    res.as_ref().expect("sweep");
    let ev = single_event::<outcomia::FeesSweptEvent>(&res);
    assert_eq!((ev.amount, ev.treasury), (7_000, TREASURY));

    assert_eq!(f.tokens(f.wallet_treasury), 12_000);
    assert_eq!(f.book().accrued_collateral_fees, 0);
    f.reject(right, Some("InvalidWithdrawalAmount"));
}

/// Tests outcome proposal, delay maturity, finalization, and winner redemption:
/// - Primary resolver proposes `Winner(Outcome 1)`.
/// - Premature finalization before resolution delay is rejected.
/// - Finalization sets `final_outcome = Some(Winner(Outcome 1))` and status `Resolved`.
/// - Redeeming winning contracts pays full face value `P` (1_000_000 atoms per contract).
/// - Losing contracts burn for 0 payout without error.
#[test]
fn resolution_lifecycle_proposal_advance_and_winner_redemption() {
    let mut f = Fixture::new();
    f.setup_active_market(3);

    let owner_key = f.owner.pubkey();
    let admin_key = f.admin.pubkey();

    // Split 6 complete sets (6 of Outcome 0, 1, 2)
    f.send(f.complete(&owner_key, 6, true)).expect("split");

    // Advance clock past close timestamp (close_ts = 200)
    let mut clock = f.svm.get_sysvar::<Clock>();
    clock.unix_timestamp = 205;
    f.svm.set_sysvar(&clock);

    // 1. Primary resolver proposes Outcome 1 as the winner
    let outcome1 = OutcomeId::new(1, 3).unwrap();
    let proposal_ix = f.propose(
        &admin_key,
        MultiOutcomeResolution::Winner(outcome1),
        "ar://evidence-hash".into(),
        [9; 32],
        false,
    );
    let res = f.send(proposal_ix);
    res.as_ref().expect("propose");

    let ev = single_event::<outcomia::MultiOutcomeResolutionEvent>(&res);
    assert_eq!(ev.outcome, Some(MultiOutcomeResolution::Winner(outcome1)));
    assert_eq!(ev.status, PredictionStatus::Proposed);

    // 2. Cannot advance to finalize before resolution delay (10s) expires:
    // Timestamp 210 is only 5s after proposal at 205
    clock.unix_timestamp = 210;
    f.svm.set_sysvar(&clock);
    f.reject(f.advance(2), Some("PredictionProposalUnavailable"));

    // 3. Advance past maturity (205 + 10 = 215)
    clock.unix_timestamp = 216;
    f.svm.set_sysvar(&clock);

    let advance_res = f.send(f.advance(2));
    advance_res.as_ref().expect("finalize proposal");

    let market = f.market();
    assert_eq!(market.status, PredictionStatus::Resolved);
    assert_eq!(
        market.final_outcome,
        Some(MultiOutcomeResolution::Winner(outcome1))
    );

    // 4. Owner redeems 6 Outcome 1 (winner) and 6 Outcome 0 (loser):
    // Payout = 6 * 1_000_000 = 6_000_000 collateral atoms
    let mut quantities = [0u64; 8];
    quantities[0] = 6;
    quantities[1] = 6;

    let owner_cash_before = f.balance(&owner_key).free;
    let redeem_res = f.send(f.redeem(&owner_key, quantities));
    redeem_res.as_ref().expect("redeem winner");

    let ev = single_event::<outcomia::MultiOutcomeRedeemedEvent>(&redeem_res);
    assert_eq!(ev.payout, 6_000_000);
    assert_eq!(ev.outcome, MultiOutcomeResolution::Winner(outcome1));

    // Free collateral credited by exact payout
    assert_eq!(f.balance(&owner_key).free, owner_cash_before + 6_000_000);

    // Positions for 0 and 1 are cleared
    let pos = f.position(&owner_key);
    assert_eq!(pos.free[0], 0);
    assert_eq!(pos.free[1], 0);
    assert_eq!(pos.free[2], 6); // unredeemed Outcome 2 remains intact
}

/// Tests resolution timeout to `Invalid` and exact fractional refund redemption:
/// - When resolver fails to propose before fallback deadline, Action 3 advances to `Invalid`.
/// - Verifies the core economic invariant: `(quantity_lot * payout) % N == 0`.
/// - Every outcome contract receives an exact `(L * P) / N` refund per contract.
/// - Full 3_000_000 reserve is returned with zero residual dust in the vault.
#[test]
fn resolution_timeout_to_invalid_and_exact_refund_redemption() {
    let mut f = Fixture::new();
    f.setup_active_market(3);

    let owner_key = f.owner.pubkey();

    // Owner splits 3 complete sets (3 of A, B, C; cost = 3 * 1_000_000 = 3_000_000 atoms)
    f.send(f.complete(&owner_key, 3, true)).expect("split");

    // Advance clock past close_ts (200) and past fallback deadline (300)
    let mut clock = f.svm.get_sysvar::<Clock>();
    clock.unix_timestamp = 305;
    f.svm.set_sysvar(&clock);

    // 1. Action 3 advances to Invalid outcome on timeout
    let advance_res = f.send(f.advance(3));
    advance_res.as_ref().expect("invalid timeout");

    let market = f.market();
    assert_eq!(market.status, PredictionStatus::Resolved);
    assert_eq!(market.final_outcome, Some(MultiOutcomeResolution::Invalid));

    // Under Invalid, each complete set of 3 contracts refunds 1_000_000 atoms:
    // (lot * payout) / N = (3 * 1_000_000) / 3 = 1_000_000 atoms for 3 contracts
    let owner_cash_before = f.balance(&owner_key).free;

    // 2. Redeem 3 Outcome 0 contracts -> yields exactly 1_000_000 atoms
    let mut q = [0u64; 8];
    q[0] = 3;
    f.send(f.redeem(&owner_key, q))
        .expect("redeem invalid outcome 0");
    assert_eq!(f.balance(&owner_key).free, owner_cash_before + 1_000_000);

    // 3. Redeem 3 Outcome 1 contracts -> yields another 1_000_000 atoms
    q = [0u64; 8];
    q[1] = 3;
    f.send(f.redeem(&owner_key, q))
        .expect("redeem invalid outcome 1");
    assert_eq!(f.balance(&owner_key).free, owner_cash_before + 2_000_000);

    // 4. Redeem 3 Outcome 2 contracts -> yields the final 1_000_000 atoms
    q = [0u64; 8];
    q[2] = 3;
    f.send(f.redeem(&owner_key, q))
        .expect("redeem invalid outcome 2");
    assert_eq!(f.balance(&owner_key).free, owner_cash_before + 3_000_000);

    // 5. Invariant check: all contracts burned and exactly 100% of collateral reserve drained (zero dust)
    assert_eq!(f.market().backing_reserve, 0);
    assert_eq!(f.tokens(f.reserve()), 0);
}

#[test]
fn ladder_exceeds_64_orders_and_rejects_stale_neighbors_atomically() {
    let mut f = Fixture::new();
    f.setup_active_market(3);
    let owner = f.owner.pubkey();
    let outcome = OutcomeId::new(0, 3).unwrap();
    for id in 1..=70 {
        f.send(f.place_order(&owner, outcome, OrderSide::Bid, 10_000, 3, id))
            .unwrap();
    }
    assert_eq!(f.book().open_order_count, 70);
    let mut bad = f.cancel_order(&owner, 35);
    // Supply an unrelated previous node; all balances and links must roll back.
    let previous = bad.accounts.len() - 2;
    bad.accounts[previous].pubkey = f.order_key(1);
    let before = f.balance(&owner).free;
    assert!(f.send(bad).is_err());
    assert_eq!(f.balance(&owner).free, before);
    assert_eq!(f.order(34).next, Some(f.order_key(35)));
    f.send(f.cancel_order(&owner, 35)).unwrap();
    assert_eq!(f.order(34).next, Some(f.order_key(36)));
    assert_eq!(f.order(36).previous, Some(f.order_key(34)));
    f.send(f.cancel_order(&owner, 1)).unwrap();
    assert_eq!(f.book().heads[0].unwrap().order, f.order_key(2));
    f.send(f.cancel_order(&owner, 70)).unwrap();
    assert_eq!(f.order(69).next, None);
}

#[test]
fn eight_outcome_budget_and_atomic_multi_maker_fills() {
    let mut f = Fixture::new();
    let mut measurements = Vec::new();
    let creation = f.creation(f.terms(8));
    let bytes = wincode::serialize(&f.transaction(creation.clone()))
        .unwrap()
        .len();
    let meta = f.send(creation).unwrap();
    measurements.push(("create", bytes, meta.compute_units_consumed));
    let admin = f.admin.pubkey();
    let owner = f.owner.pubkey();
    let taker = f.taker.pubkey();
    f.send(f.init_book(&admin)).unwrap();
    f.send(f.manage(true)).unwrap();
    for user in [owner, taker] {
        f.send(f.position_init(&user)).unwrap();
        f.send(f.balance_init(&user)).unwrap();
        let wallet = if user == owner {
            f.wallet_owner
        } else {
            f.wallet_taker
        };
        f.send(f.asset_transfer(&user, wallet, 20_000_000, false))
            .unwrap();
    }
    let split = f.complete(&owner, 16, true);
    let bytes = wincode::serialize(&f.transaction(split.clone()))
        .unwrap()
        .len();
    let meta = f.send(split).unwrap();
    measurements.push(("split", bytes, meta.compute_units_consumed));
    let outcome = OutcomeId::new(7, 8).unwrap();
    for id in 1..=2 {
        let ix = f.place_order(&owner, outcome, OrderSide::Ask, 100_000, 8, id);
        let bytes = wincode::serialize(&f.transaction(ix.clone()))
            .unwrap()
            .len();
        let meta = f.send(ix).unwrap();
        measurements.push(("place", bytes, meta.compute_units_consumed));
    }
    let first = f.match_order(&taker, &owner, 1, outcome, OrderSide::Bid, 100_000, 8, 100);
    let second = f.match_order(&taker, &owner, 2, outcome, OrderSide::Bid, 100_000, 8, 100);
    let stale = f.match_order(&taker, &owner, 2, outcome, OrderSide::Bid, 100_000, 8, 0);
    let rejected = f.transaction_many(&[first.clone(), stale]);
    assert!(f.svm.send_transaction(rejected).is_err());
    assert_eq!(f.position(&taker).free[7], 0);
    assert_eq!(f.order(1).remaining_quantity, 8);
    let tx = f.transaction_many(&[first.clone(), second.clone()]);
    let bytes = wincode::serialize(&tx).unwrap().len();
    assert!(bytes <= 1232);
    let meta = f.svm.send_transaction(tx).unwrap();
    measurements.push(("two-maker", bytes, meta.compute_units_consumed));
    assert_eq!(f.position(&taker).free[7], 16);
    assert_eq!(f.book().open_order_count, 0);
    let mut clock = f.svm.get_sysvar::<Clock>();
    clock.unix_timestamp = 205;
    f.svm.set_sysvar(&clock);
    let proposal = f.propose(
        &admin,
        MultiOutcomeResolution::Winner(outcome),
        "ar://budget-evidence".into(),
        [9; 32],
        false,
    );
    let bytes = wincode::serialize(&f.transaction(proposal.clone()))
        .unwrap()
        .len();
    let meta = f.send(proposal).unwrap();
    measurements.push(("propose", bytes, meta.compute_units_consumed));
    clock.unix_timestamp = 216;
    f.svm.set_sysvar(&clock);
    let finalize = f.advance(2);
    let bytes = wincode::serialize(&f.transaction(finalize.clone()))
        .unwrap()
        .len();
    let meta = f.send(finalize).unwrap();
    measurements.push(("finalize", bytes, meta.compute_units_consumed));
    let mut quantities = [0; 8];
    quantities[7] = 16;
    let redeem = f.redeem(&taker, quantities);
    let bytes = wincode::serialize(&f.transaction(redeem.clone()))
        .unwrap()
        .len();
    let meta = f.send(redeem).unwrap();
    measurements.push(("redeem", bytes, meta.compute_units_consumed));
    assert_eq!(f.market().backing_reserve, 0);
    for (operation, bytes, compute) in measurements {
        assert!(bytes <= 1232);
        assert!(compute < 200_000, "{operation}: {compute}");
        println!("MULTI_BUDGET {operation} outcomes=8 bytes={bytes} compute={compute}");
    }
}

#[path = "multi_outcome_orders/staging.rs"]
mod staging;

// ============================================================================
// N-way complete-set (complementary) matching
// ============================================================================

/// Builds `MatchMultiOutcomeComplement` against the current best same-side head
/// of every other outcome, with `[order, next, cash, position]` per maker.
fn complement_ix(
    f: &Fixture,
    taker: &Pubkey,
    outcome: OutcomeId,
    side: OrderSide,
    limit_price: u64,
    quantity: u64,
    fee_bps: u16,
) -> Instruction {
    let count = f.market().terms.outcome_labels.len() as u8;
    let book = f.book();
    let heads: Vec<(Pubkey, MultiOutcomeOrder)> = (0..count)
        .filter(|j| *j != outcome.index())
        .map(|j| {
            let o = OutcomeId::new(j, count).unwrap();
            let r = book.heads[outcomia::multi_outcome_trading::slot(o, side)].expect("head");
            (r.order, f.read::<MultiOutcomeOrder>(r.order))
        })
        .collect();
    let fill = heads
        .iter()
        .map(|(_, o)| o.remaining_quantity)
        .fold(quantity, u64::min);
    let mut accounts = outcomia::accounts::MatchMultiOutcomeComplement {
        taker: *taker,
        market: f.market_key(),
        book: f.book_key(),
        protocol_config: f.config_key(),
        taker_cash: f.balance_key(taker),
        taker_position: f.position_key(taker),
        mint: f.mint,
        asset_authority: pda(ASSET_AUTHORITY_SEED, &[f.mint.as_ref()]),
        asset_vault: f.global(),
        market_authority: pda(VAULT_AUTHORITY_SEED, &[f.market_key().as_ref()]),
        market_vault: f.reserve(),
        token_program: anchor_spl::token::ID,
    }
    .to_account_metas(None);
    for (key, o) in &heads {
        let next = if o.remaining_quantity == fill {
            o.next.unwrap_or(outcomia::ID)
        } else {
            outcomia::ID
        };
        accounts.push(AccountMeta::new(*key, false));
        accounts.push(if next == outcomia::ID {
            AccountMeta::new_readonly(next, false)
        } else {
            AccountMeta::new(next, false)
        });
        accounts.push(AccountMeta::new(f.balance_key(&o.owner), false));
        accounts.push(AccountMeta::new(f.position_key(&o.owner), false));
    }
    Instruction::new_with_bytes(
        outcomia::ID,
        &outcomia::instruction::MatchMultiOutcomeComplement {
            outcome,
            taker_side: side,
            limit_price,
            quantity,
            expected_fee_bps: fee_bps,
        }
        .data(),
        accounts,
    )
}

/// Reserve equals every outcome's (equal) supply times the payout, and the
/// global vault equals both traders' shared claims plus book fees.
fn assert_full_sets_conserved(f: &Fixture) {
    let m = f.market();
    let count = m.terms.outcome_labels.len();
    assert!(m.supplies[..count].iter().all(|s| *s == m.supplies[0]));
    assert_eq!(
        m.backing_reserve,
        m.supplies[0] * m.terms.payout_per_contract
    );
    assert_eq!(f.tokens(f.reserve()), m.backing_reserve);
    let claims: u64 = [f.owner.pubkey(), f.taker.pubkey()]
        .iter()
        .map(|k| {
            let b = f.balance(k);
            b.free + b.locked
        })
        .sum();
    assert_eq!(
        f.tokens(f.global()),
        claims + f.book().accrued_collateral_fees
    );
}

#[test]
fn three_way_buys_mint_full_sets_even_when_one_maker_holds_two_legs() {
    let mut f = Fixture::new();
    f.setup_active_market(3);
    f.set_protocol_fee(100);
    let (owner, taker) = (f.owner.pubkey(), f.taker.pubkey());
    let [o0, o1, o2] = [0, 1, 2].map(|i| OutcomeId::new(i, 3).unwrap());
    // One maker holds the best bid on both other outcomes: its cash and
    // position accounts appear twice and must absorb both legs' deltas.
    f.send(f.place_order(&owner, o1, OrderSide::Bid, 300_000, 6, 1))
        .expect("bid 1");
    f.send(f.place_order(&owner, o2, OrderSide::Bid, 250_000, 9, 2))
        .expect("bid 2");
    assert_eq!(f.balance(&owner).locked, 1_800_000 + 2_250_000);
    let taker_cash = f.balance(&taker).free;

    // Taker bids 0.50 for outcome 0: buys at 1 - 0.30 - 0.25 = 0.45, capped at 6.
    let res = f.send(complement_ix(
        &f,
        &taker,
        o0,
        OrderSide::Bid,
        500_000,
        12,
        100,
    ));
    res.as_ref().expect("complement mint");
    let m = f.market();
    assert_eq!(&m.supplies[..3], &[6, 6, 6]);
    assert_eq!(m.backing_reserve, 6_000_000);
    // Taker pays 6 x 0.45 = 2.7 plus a 1% fee of 27,000.
    assert_eq!(f.balance(&taker).free, taker_cash - 2_700_000 - 27_000);
    assert_eq!(f.position(&taker).free[0], 6);
    // Both legs debit the same maker cash: 1.8 (all of bid 1) + 1.5 (part of bid 2).
    assert_eq!(f.balance(&owner).locked, 2_250_000 - 1_500_000);
    let p = f.position(&owner);
    assert_eq!((p.free[1], p.free[2]), (6, 6));
    // Bid 1 completed and left the book; bid 2 keeps 3 and stays head.
    assert_eq!(f.order(1).status, OrderStatus::Filled);
    assert_eq!(f.order(2).remaining_quantity, 3);
    assert_eq!(f.order(2).locked_amount, 750_000);
    let book = f.book();
    assert!(book.heads[outcomia::multi_outcome_trading::slot(o1, OrderSide::Bid)].is_none());
    assert_eq!(
        book.heads[outcomia::multi_outcome_trading::slot(o2, OrderSide::Bid)].map(|r| r.order),
        Some(f.order_key(2))
    );
    assert_eq!((book.open_order_count, f.market().open_order_count), (1, 1));
    assert_eq!(book.accrued_collateral_fees, 27_000);
    // One event per leg; the taker leg's counterparty is the complete set.
    let events = support::events::events::<outcomia::MultiOutcomeFillEvent>(&res);
    assert_eq!(events.len(), 3);
    let taker_leg = events.iter().find(|e| e.outcome == o0).unwrap();
    assert_eq!(
        (taker_leg.price, taker_leg.fee_atoms, taker_leg.maker),
        (450_000, 27_000, Pubkey::default())
    );
    assert!(events
        .iter()
        .filter(|e| e.outcome != o0)
        .all(|e| e.fee_atoms == 0 && e.maker == owner));
    assert_full_sets_conserved(&f);
}

#[test]
fn three_way_sells_merge_full_sets_out_of_the_reserve() {
    let mut f = Fixture::new();
    f.setup_active_market(3);
    f.set_protocol_fee(100);
    let (owner, taker) = (f.owner.pubkey(), f.taker.pubkey());
    let [o0, o1, o2] = [0, 1, 2].map(|i| OutcomeId::new(i, 3).unwrap());
    f.send(f.complete(&owner, 6, true)).expect("owner split");
    f.send(f.complete(&taker, 6, true)).expect("taker split");
    f.send(f.place_order(&owner, o1, OrderSide::Ask, 400_000, 3, 1))
        .expect("ask 1");
    f.send(f.place_order(&owner, o2, OrderSide::Ask, 350_000, 3, 2))
        .expect("ask 2");
    let (owner_cash, taker_cash) = (f.balance(&owner).free, f.balance(&taker).free);

    // Taker sells outcome 0 at 0.20 or better: receives 1 - 0.40 - 0.35 = 0.25.
    f.send(complement_ix(
        &f,
        &taker,
        o0,
        OrderSide::Ask,
        200_000,
        3,
        100,
    ))
    .expect("complement merge");
    let m = f.market();
    assert_eq!(&m.supplies[..3], &[9, 9, 9]);
    assert_eq!(m.backing_reserve, 9_000_000);
    assert_eq!(f.position(&taker).free[0], 3);
    // Taker receives 3 x 0.25 = 0.75 minus a 7,500 fee; maker receives 2.25.
    assert_eq!(f.balance(&taker).free, taker_cash + 750_000 - 7_500);
    assert_eq!(f.balance(&owner).free, owner_cash + 1_200_000 + 1_050_000);
    let p = f.position(&owner);
    assert_eq!((p.locked[1], p.locked[2]), (0, 0));
    assert_eq!(f.book().open_order_count, 0);
    assert_full_sets_conserved(&f);
}

#[test]
fn complement_rejects_missing_heads_non_heads_noncrossing_self_and_crossed_placement() {
    let mut f = Fixture::new();
    f.setup_active_market(3);
    // Quotes below sign a zero fee; the stale-quote case signs 25 bps.
    f.set_protocol_fee(0);
    let (owner, taker) = (f.owner.pubkey(), f.taker.pubkey());
    let [o0, o1, o2] = [0, 1, 2].map(|i| OutcomeId::new(i, 3).unwrap());
    f.send(f.place_order(&owner, o1, OrderSide::Bid, 300_000, 3, 1))
        .expect("bid 1");
    // Outcome 2 has no bid: no full set can form.
    let missing = Instruction::new_with_bytes(
        outcomia::ID,
        &outcomia::instruction::MatchMultiOutcomeComplement {
            outcome: o0,
            taker_side: OrderSide::Bid,
            limit_price: 900_000,
            quantity: 3,
            expected_fee_bps: 0,
        }
        .data(),
        outcomia::accounts::MatchMultiOutcomeComplement {
            taker,
            market: f.market_key(),
            book: f.book_key(),
            protocol_config: f.config_key(),
            taker_cash: f.balance_key(&taker),
            taker_position: f.position_key(&taker),
            mint: f.mint,
            asset_authority: pda(ASSET_AUTHORITY_SEED, &[f.mint.as_ref()]),
            asset_vault: f.global(),
            market_authority: pda(VAULT_AUTHORITY_SEED, &[f.market_key().as_ref()]),
            market_vault: f.reserve(),
            token_program: anchor_spl::token::ID,
        }
        .to_account_metas(None),
    );
    f.reject(missing, Some("InvalidComplementMatch"));

    f.send(f.place_order(&owner, o2, OrderSide::Bid, 250_000, 3, 2))
        .expect("bid 2");
    f.send(f.place_order(&owner, o1, OrderSide::Bid, 290_000, 3, 3))
        .expect("worse bid 1");
    // 0.44 + 0.30 + 0.25 < 1: no cross.
    f.reject(
        complement_ix(&f, &taker, o0, OrderSide::Bid, 440_000, 3, 0),
        Some("OrdersDoNotCross"),
    );
    // A non-head maker cannot be substituted for the book's head.
    let mut swapped = complement_ix(&f, &taker, o0, OrderSide::Bid, 450_000, 3, 0);
    let head_index = swapped
        .accounts
        .iter()
        .position(|m| m.pubkey == f.order_key(1))
        .unwrap();
    swapped.accounts[head_index].pubkey = f.order_key(3);
    f.reject(swapped, Some("MakerNotFifoHead"));
    // A malformed remaining-account list is rejected.
    let mut short = complement_ix(&f, &taker, o0, OrderSide::Bid, 450_000, 3, 0);
    short.accounts.pop();
    f.reject(short, Some("InvalidComplementMatch"));
    // Stale fee quote.
    f.reject(
        complement_ix(&f, &taker, o0, OrderSide::Bid, 450_000, 3, 25),
        Some("MultiOutcomeFeeQuoteChanged"),
    );
    // Self-trade: the maker cannot complete a set against its own bids.
    f.reject(
        complement_ix(&f, &owner, o0, OrderSide::Bid, 450_000, 3, 0),
        Some("SelfTradeNotAllowed"),
    );
    // Placement cannot rest a bid that completes a set (0.45 + 0.30 + 0.25 = 1)...
    f.reject(
        f.place_order(&taker, o0, OrderSide::Bid, 450_000, 3, 4),
        Some("InvalidPrice"),
    );
    // ...but one tick below rests normally.
    f.send(f.place_order(&taker, o0, OrderSide::Bid, 440_000, 3, 4))
        .expect("rest");
    assert_eq!(&f.market().supplies[..3], &[0, 0, 0]);
    assert_full_sets_conserved(&f);
}

/// Eight outcomes is the largest market: seven maker legs in one instruction
/// must stay inside the default per-instruction compute budget.
#[test]
fn eight_way_mint_fits_the_default_compute_budget() {
    let mut f = Fixture::new();
    f.setup_active_market(8);
    f.set_protocol_fee(100);
    let (owner, taker) = (f.owner.pubkey(), f.taker.pubkey());
    let ids: Vec<OutcomeId> = (0..8).map(|i| OutcomeId::new(i, 8).unwrap()).collect();
    // Bids of 0.10 on outcomes 1..=7 (sum 0.70) let outcome 0 buy at 0.30.
    for (n, o) in ids[1..].iter().enumerate() {
        f.send(f.place_order(&owner, *o, OrderSide::Bid, 100_000, 8, n as u64 + 1))
            .expect("bid");
    }
    let res = f.send(complement_ix(
        &f,
        &taker,
        ids[0],
        OrderSide::Bid,
        400_000,
        8,
        100,
    ));
    let meta = res.as_ref().expect("eight-way mint");
    println!(
        "eight-way mint compute units: {}",
        meta.compute_units_consumed
    );
    // About 98k: per-maker address checks use stored bumps, so the cost no
    // longer depends on the wallets (it used to range from 105k to 200k).
    assert!(meta.compute_units_consumed < 150_000);
    assert_eq!(&f.market().supplies[..8], &[8; 8]);
    assert_eq!(f.position(&taker).free[0], 8);
    assert_eq!(f.book().open_order_count, 0);
    assert_eq!(
        support::events::events::<outcomia::MultiOutcomeFillEvent>(&res).len(),
        8
    );
    assert_full_sets_conserved(&f);
}

/// Tests outcome disputes on a multi-outcome market (club rules milestone 3):
/// - a holder disputes inside the window with a one-token bond;
/// - finalization waits for the ruling;
/// - the market's creator, resolver and fallback resolver cannot rule;
/// - an overturn must name another outcome, and the bond returns to the disputer.
#[test]
fn multi_outcome_dispute_is_overturned_by_an_eligible_admin() {
    let mut f = Fixture::new();
    f.setup_active_market(3);
    let owner_key = f.owner.pubkey();
    f.send(f.complete(&owner_key, 6, true)).expect("split");
    let mut clock = f.svm.get_sysvar::<Clock>();
    clock.unix_timestamp = 205;
    f.svm.set_sysvar(&clock);
    let one = OutcomeId::new(1, 3).unwrap();
    let two = OutcomeId::new(2, 3).unwrap();
    let admin_key = f.admin.pubkey();
    f.send(f.propose(
        &admin_key,
        MultiOutcomeResolution::Winner(one),
        "ar://evidence".into(),
        [9; 32],
        false,
    ))
    .expect("propose");

    let market = f.market_key();
    let record = pda(MARKET_DISPUTE_SEED, &[market.as_ref()]);
    let vault = pda(DISPUTE_BOND_SEED, &[market.as_ref()]);
    let wallet_owner = f.wallet_owner;
    let before = f.tokens(wallet_owner);
    let open = Instruction::new_with_bytes(
        outcomia::ID,
        &outcomia::instruction::OpenMultiOutcomeDispute {}.data(),
        outcomia::accounts::OpenMultiOutcomeDispute {
            disputer: owner_key,
            market,
            dispute: record,
            position: f.position_key(&owner_key),
            dispute_config: pda(DISPUTE_CONFIG_SEED, &[]),
            mint: f.mint,
            disputer_token: wallet_owner,
            bond_vault: vault,
            club_market: pda(CLUB_MARKET_SEED, &[market.as_ref()]),
            club: None,
            token_program: anchor_spl::token::ID,
            system_program: anchor_lang::solana_program::system_program::ID,
        }
        .to_account_metas(None),
    );
    f.send(open).expect("open dispute");
    assert_eq!(f.tokens(vault), 1_000_000);
    assert_eq!(f.tokens(wallet_owner), before - 1_000_000);

    clock.unix_timestamp = 300;
    f.svm.set_sysvar(&clock);
    f.reject(f.advance(2), Some("DisputeOpen"));

    // The taker becomes an admin with no role in this market.
    let taker_key = f.taker.pubkey();
    let (taker_record, bump) =
        Pubkey::find_program_address(&[ADMIN_SEED, taker_key.as_ref()], &outcomia::ID);
    store(
        &mut f.svm,
        taker_record,
        &AdminRecord {
            authority: taker_key,
            added_by: admin_key,
            status: AdminStatus::Active,
            bump,
        },
    );
    let rule = |ruler: Pubkey, ruling: MultiOutcomeRuling| {
        Instruction::new_with_bytes(
            outcomia::ID,
            &outcomia::instruction::RuleMultiOutcomeDispute { ruling }.data(),
            outcomia::accounts::RuleMultiOutcomeDispute {
                admin: ruler,
                admin_record: Some(pda(ADMIN_SEED, &[ruler.as_ref()])),
                protocol_config: pda(PROTOCOL_CONFIG_SEED, &[]),
                market,
                dispute: record,
                dispute_config: pda(DISPUTE_CONFIG_SEED, &[]),
                // A public market: no binding, so the club records are unused.
                club_market: pda(CLUB_MARKET_SEED, &[market.as_ref()]),
                admin_club_member: outcomia::ID,
                admin_club_exit: outcomia::ID,
                admin_position: pda(
                    MULTI_OUTCOME_POSITION_SEED,
                    &[market.as_ref(), ruler.as_ref()],
                ),
                bond_vault: vault,
                recipient: wallet_owner,
                disputer: owner_key,
                club: None,
                token_program: anchor_spl::token::ID,
            }
            .to_account_metas(None),
        )
    };
    // The creator and primary resolver, then the fallback resolver.
    f.reject(
        rule(admin_key, MultiOutcomeRuling::Invalid),
        Some("IneligibleDisputeRuler"),
    );
    let fallback_key = f.fallback_admin.pubkey();
    let (fallback_record, bump) =
        Pubkey::find_program_address(&[ADMIN_SEED, fallback_key.as_ref()], &outcomia::ID);
    store(
        &mut f.svm,
        fallback_record,
        &AdminRecord {
            authority: fallback_key,
            added_by: admin_key,
            status: AdminStatus::Active,
            bump,
        },
    );
    f.reject(
        rule(fallback_key, MultiOutcomeRuling::Invalid),
        Some("IneligibleDisputeRuler"),
    );
    // The disputer, then an admin holding the market's contracts.
    let (disputer_record, bump) =
        Pubkey::find_program_address(&[ADMIN_SEED, owner_key.as_ref()], &outcomia::ID);
    store(
        &mut f.svm,
        disputer_record,
        &AdminRecord {
            authority: owner_key,
            added_by: admin_key,
            status: AdminStatus::Active,
            bump,
        },
    );
    f.reject(
        rule(owner_key, MultiOutcomeRuling::Invalid),
        Some("IneligibleDisputeRuler"),
    );
    let (position, bump) = Pubkey::find_program_address(
        &[
            MULTI_OUTCOME_POSITION_SEED,
            market.as_ref(),
            taker_key.as_ref(),
        ],
        &outcomia::ID,
    );
    let mut held = MultiOutcomePosition {
        market,
        owner: taker_key,
        free: [0; MULTI_OUTCOME_CAPACITY],
        locked: [0; MULTI_OUTCOME_CAPACITY],
        bump,
    };
    held.locked[1] = 1;
    store(&mut f.svm, position, &held);
    f.reject(
        rule(taker_key, MultiOutcomeRuling::Invalid),
        Some("IneligibleDisputeRuler"),
    );
    held.locked[1] = 0;
    store(&mut f.svm, position, &held);
    f.reject(
        rule(taker_key, MultiOutcomeRuling::Overturn(one)),
        Some("InvalidDisputeRuling"),
    );
    f.send(rule(taker_key, MultiOutcomeRuling::Overturn(two)))
        .expect("overturn");

    let m = f.market();
    assert_eq!(m.status, PredictionStatus::Resolved);
    assert_eq!(m.final_outcome, Some(MultiOutcomeResolution::Winner(two)));
    assert_eq!(f.tokens(wallet_owner), before);
    let dispute: MarketDispute = f.read(record);
    assert_eq!(dispute.state, DisputeState::Overturned);
    assert!(!dispute.club_market && !dispute.club_penalty_due);
    assert_eq!(dispute.window_seconds, 1);
}

/// Tests that nobody ruling, not even in the extension, makes the market invalid
/// and sends the bond to the treasury.
#[test]
fn an_unruled_multi_outcome_dispute_expires_and_loses_the_bond() {
    let mut f = Fixture::new();
    f.setup_active_market(3);
    let owner_key = f.owner.pubkey();
    f.send(f.complete(&owner_key, 6, true)).expect("split");
    let mut clock = f.svm.get_sysvar::<Clock>();
    clock.unix_timestamp = 205;
    f.svm.set_sysvar(&clock);
    let one = OutcomeId::new(1, 3).unwrap();
    let admin_key = f.admin.pubkey();
    f.send(f.propose(
        &admin_key,
        MultiOutcomeResolution::Winner(one),
        "ar://evidence".into(),
        [9; 32],
        false,
    ))
    .expect("propose");

    let market = f.market_key();
    let record = pda(MARKET_DISPUTE_SEED, &[market.as_ref()]);
    let vault = pda(DISPUTE_BOND_SEED, &[market.as_ref()]);
    let wallet_owner = f.wallet_owner;
    let before = f.tokens(wallet_owner);
    let open = Instruction::new_with_bytes(
        outcomia::ID,
        &outcomia::instruction::OpenMultiOutcomeDispute {}.data(),
        outcomia::accounts::OpenMultiOutcomeDispute {
            disputer: owner_key,
            market,
            dispute: record,
            position: f.position_key(&owner_key),
            dispute_config: pda(DISPUTE_CONFIG_SEED, &[]),
            mint: f.mint,
            disputer_token: wallet_owner,
            bond_vault: vault,
            club_market: pda(CLUB_MARKET_SEED, &[market.as_ref()]),
            club: None,
            token_program: anchor_spl::token::ID,
            system_program: anchor_lang::solana_program::system_program::ID,
        }
        .to_account_metas(None),
    );
    f.send(open).expect("open dispute");
    assert_eq!(f.tokens(vault), 1_000_000);
    assert_eq!(f.tokens(wallet_owner), before - 1_000_000);

    let config: DisputeConfig = f.read(pda(DISPUTE_CONFIG_SEED, &[]));
    let treasury_token = Pubkey::new_unique();
    let mut account = f.svm.get_account(&wallet_owner).unwrap();
    let mut token = TokenAccount::unpack(&account.data).unwrap();
    (token.owner, token.amount) = (config.treasury, 0);
    TokenAccount::pack(token, &mut account.data).unwrap();
    f.svm.set_account(treasury_token, account).unwrap();
    let expire = |recipient: Pubkey| {
        Instruction::new_with_bytes(
            outcomia::ID,
            &outcomia::instruction::ExpireMultiOutcomeDispute {}.data(),
            outcomia::accounts::ExpireMultiOutcomeDispute {
                market,
                dispute: record,
                dispute_config: pda(DISPUTE_CONFIG_SEED, &[]),
                bond_vault: vault,
                recipient,
                disputer: owner_key,
                club_market: pda(CLUB_MARKET_SEED, &[market.as_ref()]),
                club: None,
                token_program: anchor_spl::token::ID,
            }
            .to_account_metas(None),
        )
    };
    let dispute: MarketDispute = f.read(record);
    clock.unix_timestamp = dispute.ruling_end() - 1;
    f.svm.set_sysvar(&clock);
    f.reject(expire(treasury_token), Some("DisputeRulingNotExpired"));
    clock.unix_timestamp = dispute.ruling_end();
    f.svm.set_sysvar(&clock);
    f.reject(expire(wallet_owner), Some("InvalidBondRecipient"));
    f.send(expire(treasury_token)).expect("expire");
    assert_eq!(
        f.market().final_outcome,
        Some(MultiOutcomeResolution::Invalid)
    );
    assert_eq!(f.tokens(wallet_owner), before - 1_000_000);
    assert_eq!(f.tokens(treasury_token), 1_000_000);
    assert!(dispute.extension_seconds > 0);
}

/// Tests that an admin with no role or holding voids a multi-outcome market
/// nobody proposed an outcome for, 60 days after its fallback could act.
#[test]
fn an_admin_voids_a_stranded_multi_outcome_market() {
    let mut f = Fixture::new();
    f.setup_active_market(3);
    let owner_key = f.owner.pubkey();
    f.send(f.complete(&owner_key, 6, true)).expect("split");
    let (market, admin_key, taker_key) = (f.market_key(), f.admin.pubkey(), f.taker.pubkey());
    for wallet in [taker_key, owner_key] {
        let (record, bump) =
            Pubkey::find_program_address(&[ADMIN_SEED, wallet.as_ref()], &outcomia::ID);
        store(
            &mut f.svm,
            record,
            &AdminRecord {
                authority: wallet,
                added_by: admin_key,
                status: AdminStatus::Active,
                bump,
            },
        );
    }
    let void = |admin: Pubkey| {
        Instruction::new_with_bytes(
            outcomia::ID,
            &outcomia::instruction::VoidStrandedMultiOutcome {}.data(),
            outcomia::accounts::VoidStrandedMultiOutcome {
                admin,
                admin_record: pda(ADMIN_SEED, &[admin.as_ref()]),
                market,
                club_market: pda(CLUB_MARKET_SEED, &[market.as_ref()]),
                admin_club_member: outcomia::ID,
                admin_club_exit: outcomia::ID,
                admin_position: pda(
                    MULTI_OUTCOME_POSITION_SEED,
                    &[market.as_ref(), admin.as_ref()],
                ),
            }
            .to_account_metas(None),
        )
    };
    let fallback = f.market().terms.fallback.unwrap();
    let stranded = fallback.available_ts + STRANDED_MARKET_SECONDS;
    let mut clock = f.svm.get_sysvar::<Clock>();
    clock.unix_timestamp = stranded - 1;
    f.svm.set_sysvar(&clock);
    f.reject(void(taker_key), Some("PredictionMarketNotStranded"));
    clock.unix_timestamp = stranded;
    f.svm.set_sysvar(&clock);
    // The resolver, who could have proposed, and a holder.
    f.reject(void(admin_key), Some("IneligibleDisputeRuler"));
    f.reject(void(owner_key), Some("IneligibleDisputeRuler"));
    f.send(void(taker_key)).expect("void");
    let m = f.market();
    assert_eq!(m.status, PredictionStatus::Resolved);
    assert_eq!(m.final_outcome, Some(MultiOutcomeResolution::Invalid));
}
