//! LiteSVM integration coverage for market creation, canonical vaults, market
//! lifecycle transitions, and limit-order validation.

// LiteSVM intentionally returns rich transaction-failure metadata. Boxing it in
// every test helper would add indirection without reducing production account or
// instruction size, so this integration-test boundary permits the large error.
#![allow(clippy::result_large_err)]

mod support;

use {
    anchor_lang::{
        prelude::Pubkey,
        solana_program::{instruction::Instruction, program_pack::Pack, system_program},
        AccountDeserialize, AccountSerialize, InstructionData, ToAccountMetas,
    },
    anchor_spl::token::spl_token::state::{
        Account as SplTokenAccount, AccountState, Mint as SplMint,
    },
    litesvm::LiteSVM,
    solana_account::Account,
    solana_keypair::Keypair,
    solana_message::{Message, VersionedMessage},
    solana_signer::Signer,
    solana_transaction::versioned::VersionedTransaction,
};

const PROGRAM_BYTES: &[u8] = include_bytes!(concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../../target/deploy/outcomia.so"
));

fn ensure_trader_balance(svm: &mut LiteSVM, market: Pubkey, owner: Pubkey) -> Pubkey {
    let (address, bump) = outcomia::derive_trader_balance_pda(&outcomia::id(), &market, &owner);

    if svm.get_account(&address).is_none() {
        let state = outcomia::state::TraderBalance {
            market,
            owner,
            base_free: u64::MAX / 4,
            base_locked: 0,
            quote_free: u64::MAX / 4,
            quote_locked: 0,
            bump,
        };
        let mut data = Vec::new();
        state.try_serialize(&mut data).unwrap();
        svm.set_account(
            address,
            Account {
                lamports: svm.minimum_balance_for_rent_exemption(data.len()),
                data,
                owner: outcomia::id(),
                executable: false,
                rent_epoch: 0,
            },
        )
        .unwrap();
    }

    address
}

const TEST_PRICE_TICK_SIZE: u64 = 10_000;
const TEST_QUANTITY_LOT_SIZE: u64 = 1_000_000;
const TEST_ORDER_PRICE: u64 = 100_000_000;
const TEST_ORDER_QUANTITY: u64 = 5_000_000;

/// The taker fee currently stored in the protocol config, as a client would quote it.
fn configured_fee(svm: &LiteSVM) -> u16 {
    let data = svm.get_account(&protocol_config_address()).unwrap().data;
    outcomia::state::ProtocolConfig::try_deserialize(&mut data.as_slice())
        .unwrap()
        .taker_fee_bps
}

fn protocol_config_address() -> Pubkey {
    Pubkey::find_program_address(
        &[outcomia::constants::PROTOCOL_CONFIG_SEED],
        &outcomia::id(),
    )
    .0
}

/// Mirrors the program's canonical market custody graph for instruction setup
/// and post-transaction assertions.
fn derive_market_vault_addresses(
    program_id: &Pubkey,
    market: &Pubkey,
    base_mint: &Pubkey,
    quote_mint: &Pubkey,
) -> (Pubkey, Pubkey, Pubkey) {
    let (vault_authority, _) = Pubkey::find_program_address(
        &[outcomia::constants::VAULT_AUTHORITY_SEED, market.as_ref()],
        program_id,
    );
    let (base_vault, _) = Pubkey::find_program_address(
        &[
            outcomia::constants::VAULT_SEED,
            market.as_ref(),
            base_mint.as_ref(),
        ],
        program_id,
    );
    let (quote_vault, _) = Pubkey::find_program_address(
        &[
            outcomia::constants::VAULT_SEED,
            market.as_ref(),
            quote_mint.as_ref(),
        ],
        program_id,
    );

    (vault_authority, base_vault, quote_vault)
}

fn send_initialize_market(
    svm: &mut LiteSVM,
    payer: &Keypair,
    base_mint: Pubkey,
    quote_mint: Pubkey,
) -> (Pubkey, litesvm::types::TransactionResult) {
    send_initialize_market_with_config(
        svm,
        payer,
        base_mint,
        quote_mint,
        TEST_PRICE_TICK_SIZE,
        TEST_QUANTITY_LOT_SIZE,
    )
}

fn send_initialize_market_with_config(
    svm: &mut LiteSVM,
    payer: &Keypair,
    base_mint: Pubkey,
    quote_mint: Pubkey,
    price_tick_size: u64,
    quantity_lot_size: u64,
) -> (Pubkey, litesvm::types::TransactionResult) {
    let program_id = outcomia::id();

    let (market, _) = Pubkey::find_program_address(
        &[
            outcomia::constants::MARKET_SEED,
            base_mint.as_ref(),
            quote_mint.as_ref(),
        ],
        &program_id,
    );
    let (admin_record, _) = Pubkey::find_program_address(
        &[outcomia::constants::ADMIN_SEED, payer.pubkey().as_ref()],
        &program_id,
    );
    let (market_fees, _) = outcomia::derive_market_fees_pda(&program_id, &market);
    let (vault_authority, base_vault, quote_vault) =
        derive_market_vault_addresses(&program_id, &market, &base_mint, &quote_mint);

    let instruction = Instruction::new_with_bytes(
        program_id,
        &outcomia::instruction::InitializeMarket {
            price_tick_size,
            quantity_lot_size,
        }
        .data(),
        outcomia::accounts::InitializeMarket {
            authority: payer.pubkey(),
            admin_record,
            market,
            market_fees,
            base_mint,
            quote_mint,
            vault_authority,
            base_vault,
            quote_vault,
            token_program: anchor_spl::token::ID,
            system_program: system_program::ID,
        }
        .to_account_metas(None),
    );

    let message = Message::new_with_blockhash(
        &[instruction],
        Some(&payer.pubkey()),
        &svm.latest_blockhash(),
    );

    let transaction =
        VersionedTransaction::try_new(VersionedMessage::Legacy(message), &[payer]).unwrap();

    let result = svm.send_transaction(transaction);
    (market, result)
}

fn send_initial_limit_order(
    svm: &mut LiteSVM,
    payer: &Keypair,
    market: Pubkey,
    price: u64,
    quantity: u64,
) -> (Pubkey, litesvm::types::TransactionResult) {
    let market_state = load_market(svm, market);
    let collateral_mint = market_state.quote_mint;
    let trader_collateral =
        create_test_token_account(svm, collateral_mint, payer.pubkey(), u64::MAX);
    let (vault_authority, _, market_vault) = derive_market_vault_addresses(
        &outcomia::id(),
        &market,
        &market_state.base_mint,
        &market_state.quote_mint,
    );

    send_initial_limit_order_with_collateral(
        svm,
        payer,
        market,
        outcomia::state::OrderSide::Bid,
        price,
        quantity,
        collateral_mint,
        trader_collateral,
        vault_authority,
        market_vault,
    )
}

#[allow(clippy::too_many_arguments)]
fn send_initial_limit_order_with_collateral(
    svm: &mut LiteSVM,
    payer: &Keypair,
    market: Pubkey,
    side: outcomia::state::OrderSide,
    price: u64,
    quantity: u64,
    _collateral_mint: Pubkey,
    _trader_collateral: Pubkey,
    _vault_authority: Pubkey,
    _market_vault: Pubkey,
) -> (Pubkey, litesvm::types::TransactionResult) {
    let trader_balance = ensure_trader_balance(svm, market, payer.pubkey());
    let order_id = load_market(svm, market).next_order_id;
    let (order, _) = Pubkey::find_program_address(
        &[
            outcomia::constants::ORDER_SEED,
            market.as_ref(),
            order_id.to_le_bytes().as_ref(),
        ],
        &outcomia::id(),
    );
    let (price_level, _) = outcomia::derive_price_level_pda(&outcomia::id(), &market, side, price);
    let instruction = Instruction::new_with_bytes(
        outcomia::id(),
        &outcomia::instruction::InsertLimitOrder {
            side,
            price,
            quantity,
        }
        .data(),
        outcomia::accounts::InsertLimitOrder {
            trader: payer.pubkey(),
            market,
            order,
            price_level,
            trader_balance,
            system_program: system_program::ID,
            better_level: None,
            worse_level: None,
        }
        .to_account_metas(None),
    );
    let message = Message::new_with_blockhash(
        &[instruction],
        Some(&payer.pubkey()),
        &svm.latest_blockhash(),
    );
    let transaction =
        VersionedTransaction::try_new(VersionedMessage::Legacy(message), &[payer]).unwrap();

    (order, svm.send_transaction(transaction))
}

fn send_append_limit_order(
    svm: &mut LiteSVM,
    payer: &Keypair,
    market: Pubkey,
    side: outcomia::state::OrderSide,
    price: u64,
    quantity: u64,
    previous_order: Pubkey,
) -> (Pubkey, litesvm::types::TransactionResult) {
    let market_state = load_market(svm, market);
    let (price_level, _) = outcomia::derive_price_level_pda(&outcomia::id(), &market, side, price);
    let (vault_authority, base_vault, quote_vault) = derive_market_vault_addresses(
        &outcomia::id(),
        &market,
        &market_state.base_mint,
        &market_state.quote_mint,
    );
    let (collateral_mint, market_vault) = match side {
        outcomia::state::OrderSide::Bid => (market_state.quote_mint, quote_vault),
        outcomia::state::OrderSide::Ask => (market_state.base_mint, base_vault),
    };
    let trader_collateral =
        create_test_token_account(svm, collateral_mint, payer.pubkey(), u64::MAX);

    send_append_limit_order_with_accounts(
        svm,
        payer,
        market,
        side,
        price,
        quantity,
        previous_order,
        price_level,
        collateral_mint,
        trader_collateral,
        vault_authority,
        market_vault,
    )
}

#[allow(clippy::too_many_arguments)]
fn send_append_limit_order_with_accounts(
    svm: &mut LiteSVM,
    payer: &Keypair,
    market: Pubkey,
    side: outcomia::state::OrderSide,
    price: u64,
    quantity: u64,
    previous_order: Pubkey,
    price_level: Pubkey,
    _collateral_mint: Pubkey,
    _trader_collateral: Pubkey,
    _vault_authority: Pubkey,
    _market_vault: Pubkey,
) -> (Pubkey, litesvm::types::TransactionResult) {
    let trader_balance = ensure_trader_balance(svm, market, payer.pubkey());
    let order_id = load_market(svm, market).next_order_id;
    let (order, _) = Pubkey::find_program_address(
        &[
            outcomia::constants::ORDER_SEED,
            market.as_ref(),
            order_id.to_le_bytes().as_ref(),
        ],
        &outcomia::id(),
    );
    let instruction = Instruction::new_with_bytes(
        outcomia::id(),
        &outcomia::instruction::AppendLimitOrder {
            side,
            price,
            quantity,
        }
        .data(),
        outcomia::accounts::AppendLimitOrder {
            trader: payer.pubkey(),
            market,
            order,
            price_level,
            previous_order,
            trader_balance,
            system_program: system_program::ID,
        }
        .to_account_metas(None),
    );
    let message = Message::new_with_blockhash(
        &[instruction],
        Some(&payer.pubkey()),
        &svm.latest_blockhash(),
    );
    let transaction =
        VersionedTransaction::try_new(VersionedMessage::Legacy(message), &[payer]).unwrap();

    (order, svm.send_transaction(transaction))
}

#[allow(clippy::too_many_arguments)]
fn send_insert_limit_order(
    svm: &mut LiteSVM,
    payer: &Keypair,
    market: Pubkey,
    side: outcomia::state::OrderSide,
    price: u64,
    quantity: u64,
    better_level: Option<Pubkey>,
    worse_level: Option<Pubkey>,
) -> (Pubkey, litesvm::types::TransactionResult) {
    let market_state = load_market(svm, market);
    let trader_balance = ensure_trader_balance(svm, market, payer.pubkey());
    let order_id = market_state.next_order_id;
    let (order, _) = Pubkey::find_program_address(
        &[
            outcomia::constants::ORDER_SEED,
            market.as_ref(),
            order_id.to_le_bytes().as_ref(),
        ],
        &outcomia::id(),
    );
    let (price_level, _) = outcomia::derive_price_level_pda(&outcomia::id(), &market, side, price);
    let (_vault_authority, base_vault, quote_vault) = derive_market_vault_addresses(
        &outcomia::id(),
        &market,
        &market_state.base_mint,
        &market_state.quote_mint,
    );
    let (collateral_mint, _market_vault) = match side {
        outcomia::state::OrderSide::Bid => (market_state.quote_mint, quote_vault),
        outcomia::state::OrderSide::Ask => (market_state.base_mint, base_vault),
    };
    let _trader_collateral =
        create_test_token_account(svm, collateral_mint, payer.pubkey(), u64::MAX);
    let instruction = Instruction::new_with_bytes(
        outcomia::id(),
        &outcomia::instruction::InsertLimitOrder {
            side,
            price,
            quantity,
        }
        .data(),
        outcomia::accounts::InsertLimitOrder {
            trader: payer.pubkey(),
            market,
            order,
            price_level,
            trader_balance,
            system_program: system_program::ID,
            better_level,
            worse_level,
        }
        .to_account_metas(None),
    );
    let message = Message::new_with_blockhash(
        &[instruction],
        Some(&payer.pubkey()),
        &svm.latest_blockhash(),
    );
    let transaction =
        VersionedTransaction::try_new(VersionedMessage::Legacy(message), &[payer]).unwrap();

    (order, svm.send_transaction(transaction))
}

/// Inserts a level and fails the test immediately if the setup transaction is
/// rejected. Returning both PDAs keeps multi-level topology tests readable.
#[allow(clippy::too_many_arguments)]
fn insert_level_successfully(
    svm: &mut LiteSVM,
    payer: &Keypair,
    market: Pubkey,
    side: outcomia::state::OrderSide,
    price: u64,
    better_level: Option<Pubkey>,
    worse_level: Option<Pubkey>,
) -> (Pubkey, Pubkey) {
    let (order, result) = send_insert_limit_order(
        svm,
        payer,
        market,
        side,
        price,
        TEST_ORDER_QUANTITY,
        better_level,
        worse_level,
    );
    assert!(result.is_ok(), "price-level insertion failed: {result:?}");

    let (level, _) = outcomia::derive_price_level_pda(&outcomia::id(), &market, side, price);
    (order, level)
}

fn send_pause_market(
    svm: &mut LiteSVM,
    authority: &Keypair,
    market: Pubkey,
) -> litesvm::types::TransactionResult {
    let instruction = Instruction::new_with_bytes(
        outcomia::id(),
        &outcomia::instruction::PauseMarket {}.data(),
        outcomia::accounts::PauseMarket {
            authority: authority.pubkey(),
            market,
        }
        .to_account_metas(None),
    );
    let message = Message::new_with_blockhash(
        &[instruction],
        Some(&authority.pubkey()),
        &svm.latest_blockhash(),
    );
    let transaction =
        VersionedTransaction::try_new(VersionedMessage::Legacy(message), &[authority]).unwrap();

    svm.send_transaction(transaction)
}

struct ActiveMarketFixture {
    svm: LiteSVM,
    payer: Keypair,
    market: Pubkey,
    base_mint: Pubkey,
    quote_mint: Pubkey,
    vault_authority: Pubkey,
    base_vault: Pubkey,
    quote_vault: Pubkey,
}

fn setup_active_market(
    base_decimals: u8,
    price_tick_size: u64,
    quantity_lot_size: u64,
) -> ActiveMarketFixture {
    let mut svm = LiteSVM::new();
    let payer = Keypair::new();
    svm.add_program(outcomia::id(), PROGRAM_BYTES).unwrap();
    svm.airdrop(&payer.pubkey(), 1_000_000_000).unwrap();
    store_admin_record(
        &mut svm,
        payer.pubkey(),
        outcomia::state::AdminStatus::Active,
    );
    store_protocol_config(&mut svm, payer.pubkey(), 0);
    let base_mint = create_test_mint(&mut svm, base_decimals);
    let quote_mint = create_test_mint(&mut svm, 6);
    let (market, result) = send_initialize_market_with_config(
        &mut svm,
        &payer,
        base_mint,
        quote_mint,
        price_tick_size,
        quantity_lot_size,
    );
    assert!(result.is_ok(), "market initialization failed: {result:?}");
    let (vault_authority, base_vault, quote_vault) =
        derive_market_vault_addresses(&outcomia::id(), &market, &base_mint, &quote_mint);

    ActiveMarketFixture {
        svm,
        payer,
        market,
        base_mint,
        quote_mint,
        vault_authority,
        base_vault,
        quote_vault,
    }
}

fn store_admin_record(svm: &mut LiteSVM, authority: Pubkey, status: outcomia::state::AdminStatus) {
    let (address, bump) = Pubkey::find_program_address(
        &[outcomia::constants::ADMIN_SEED, authority.as_ref()],
        &outcomia::id(),
    );
    let state = outcomia::state::AdminRecord {
        authority,
        added_by: authority,
        status,
        bump,
    };
    let mut data = Vec::new();
    state.try_serialize(&mut data).unwrap();

    svm.set_account(
        address,
        Account {
            lamports: svm.minimum_balance_for_rent_exemption(data.len()),
            data,
            owner: outcomia::id(),
            executable: false,
            rent_epoch: 0,
        },
    )
    .unwrap();
}

fn store_protocol_config(svm: &mut LiteSVM, super_admin: Pubkey, taker_fee_bps: u16) {
    let (address, bump) = Pubkey::find_program_address(
        &[outcomia::constants::PROTOCOL_CONFIG_SEED],
        &outcomia::id(),
    );
    let state = outcomia::state::ProtocolConfig {
        super_admin,
        taker_fee_bps,
        bump,
    };
    let mut data = Vec::new();
    state.try_serialize(&mut data).unwrap();

    svm.set_account(
        address,
        Account {
            lamports: svm.minimum_balance_for_rent_exemption(data.len()),
            data,
            owner: outcomia::id(),
            executable: false,
            rent_epoch: 0,
        },
    )
    .unwrap();
}

/// Stores a program-owned price-level account at an arbitrary address. This is
/// used only to prove that handler-side PDA validation rejects structurally
/// valid account data placed at a noncanonical key.
fn store_price_level_at(svm: &mut LiteSVM, address: Pubkey, state: outcomia::state::PriceLevel) {
    let mut data = Vec::new();
    state.try_serialize(&mut data).unwrap();

    svm.set_account(
        address,
        Account {
            lamports: svm.minimum_balance_for_rent_exemption(data.len()),
            data,
            owner: outcomia::id(),
            executable: false,
            rent_epoch: 0,
        },
    )
    .unwrap();
}

fn create_test_mint(svm: &mut LiteSVM, decimals: u8) -> Pubkey {
    let mint = Pubkey::new_unique();

    let mint_state = SplMint {
        decimals,
        is_initialized: true,
        ..SplMint::default()
    };

    let mut data = vec![0_u8; SplMint::LEN];
    SplMint::pack(mint_state, &mut data).unwrap();

    svm.set_account(
        mint,
        Account {
            lamports: svm.minimum_balance_for_rent_exemption(SplMint::LEN),
            data,
            owner: anchor_spl::token::ID,
            executable: false,
            rent_epoch: 0,
        },
    )
    .unwrap();

    mint
}

fn create_test_token_account(
    svm: &mut LiteSVM,
    mint: Pubkey,
    owner: Pubkey,
    amount: u64,
) -> Pubkey {
    let address = Pubkey::new_unique();
    let token_state = SplTokenAccount {
        mint,
        owner,
        amount,
        state: AccountState::Initialized,
        ..SplTokenAccount::default()
    };
    let mut data = vec![0_u8; SplTokenAccount::LEN];
    SplTokenAccount::pack(token_state, &mut data).unwrap();

    svm.set_account(
        address,
        Account {
            lamports: svm.minimum_balance_for_rent_exemption(SplTokenAccount::LEN),
            data,
            owner: anchor_spl::token::ID,
            executable: false,
            rent_epoch: 0,
        },
    )
    .unwrap();

    address
}

fn token_balance(svm: &LiteSVM, address: Pubkey) -> u64 {
    let account = svm.get_account(&address).unwrap();
    SplTokenAccount::unpack(&account.data).unwrap().amount
}

/// Replaces a test vault's token amount while preserving its canonical mint
/// and owner. Matching moves only internal claims, so explicitly backing
/// injected fixture ledgers lets conservation tests start from valid custody.
fn set_token_balance(svm: &mut LiteSVM, address: Pubkey, amount: u64) {
    let mut account = svm.get_account(&address).unwrap();
    let mut token = SplTokenAccount::unpack(&account.data).unwrap();
    token.amount = amount;
    SplTokenAccount::pack(token, &mut account.data).unwrap();
    svm.set_account(address, account).unwrap();
}

fn load_market(svm: &LiteSVM, address: Pubkey) -> outcomia::state::Market {
    let account = svm.get_account(&address).unwrap();
    let mut data: &[u8] = &account.data;
    outcomia::state::Market::try_deserialize(&mut data).unwrap()
}

/// Overwrites a market in place, keeping its allocated length. `Market` holds
/// `Option<u64>` fields, so its encoding can be shorter than the allocation.
fn store_market(svm: &mut LiteSVM, address: Pubkey, state: &outcomia::state::Market) {
    let mut account = svm.get_account(&address).unwrap();
    let mut data = Vec::new();
    state.try_serialize(&mut data).unwrap();
    assert!(data.len() <= account.data.len());
    account.data[..data.len()].copy_from_slice(&data);
    svm.set_account(address, account).unwrap();
}

fn load_market_fees(svm: &LiteSVM, address: Pubkey) -> outcomia::state::MarketFees {
    let account = svm.get_account(&address).unwrap();
    let mut data: &[u8] = &account.data;
    outcomia::state::MarketFees::try_deserialize(&mut data).unwrap()
}

fn store_market_fees(svm: &mut LiteSVM, address: Pubkey, state: &outcomia::state::MarketFees) {
    let mut account = svm.get_account(&address).unwrap();
    let mut data = Vec::new();
    state.try_serialize(&mut data).unwrap();
    account.data = data;
    svm.set_account(address, account).unwrap();
}

fn load_order(svm: &LiteSVM, address: Pubkey) -> outcomia::state::Order {
    let account = svm.get_account(&address).unwrap();
    let mut data: &[u8] = &account.data;
    outcomia::state::Order::try_deserialize(&mut data).unwrap()
}

fn load_trader_balance(
    svm: &LiteSVM,
    market: Pubkey,
    owner: Pubkey,
) -> outcomia::state::TraderBalance {
    let address = outcomia::derive_trader_balance_pda(&outcomia::id(), &market, &owner).0;
    let account = svm.get_account(&address).unwrap();
    let mut data: &[u8] = &account.data;
    outcomia::state::TraderBalance::try_deserialize(&mut data).unwrap()
}

/// Returns aggregate base and quote claims for a unique set of market owners.
///
/// Aggregation uses `u128` so the test itself cannot hide a protocol defect by
/// overflowing while several valid `u64` balances are summed.
///
/// # Inputs
/// VM, market and a complete unique list of owners in this fixture.
///
/// # Errors
/// Panics for duplicates, missing ledgers or u128 addition overflow.
///
/// # Returns
/// Aggregate base and quote free+locked claims as u128; protocol fees are added separately.
fn aggregate_market_claims(svm: &LiteSVM, market: Pubkey, owners: &[Pubkey]) -> (u128, u128) {
    for (index, owner) in owners.iter().enumerate() {
        assert!(
            !owners[..index].contains(owner),
            "duplicate owner would double-count conservation claims"
        );
    }

    owners
        .iter()
        .fold((0_u128, 0_u128), |(base_total, quote_total), owner| {
            let balance = load_trader_balance(svm, market, *owner);
            (
                base_total
                    .checked_add(u128::from(balance.base_free))
                    .and_then(|total| total.checked_add(u128::from(balance.base_locked)))
                    .expect("base claim total overflowed"),
                quote_total
                    .checked_add(u128::from(balance.quote_free))
                    .and_then(|total| total.checked_add(u128::from(balance.quote_locked)))
                    .expect("quote claim total overflowed"),
            )
        })
}

/// Makes canonical vault amounts exactly back the injected fixture claims.
///
/// # Inputs
/// Mutable VM, market and all funded owner keys.
///
/// # Errors
/// Panics for missing state, duplicates, overflow or totals too large for a u64 vault amount.
///
/// # Returns
/// Canonical vault amounts are host-set to base claims and quote claims plus fees; this bypasses
/// deposits and is not an economic transition.
fn back_market_claims(svm: &mut LiteSVM, market: Pubkey, owners: &[Pubkey]) {
    let market_state = load_market(svm, market);
    let (_, base_vault, quote_vault) = derive_market_vault_addresses(
        &outcomia::id(),
        &market,
        &market_state.base_mint,
        &market_state.quote_mint,
    );
    let (base_claims, quote_claims) = aggregate_market_claims(svm, market, owners);
    let market_fees_address = outcomia::derive_market_fees_pda(&outcomia::id(), &market).0;
    let protocol_quote_fees =
        u128::from(load_market_fees(svm, market_fees_address).accrued_quote_fees);
    let quote_backing = quote_claims
        .checked_add(protocol_quote_fees)
        .expect("fixture quote claims plus protocol fees overflowed");

    set_token_balance(
        svm,
        base_vault,
        u64::try_from(base_claims).expect("fixture base claims exceed vault representation"),
    );
    set_token_balance(
        svm,
        quote_vault,
        u64::try_from(quote_backing).expect("fixture quote backing exceeds vault representation"),
    );
}

/// Proves that physical custody equals trader claims plus protocol revenue.
///
/// # Inputs
/// VM, spot market and every owner whose claims are part of the fixture.
///
/// # Errors
/// Panics when accounts are missing, owners repeat or custody differs from claims plus fees.
///
/// # Returns
/// Unit after proving base-vault equality and quote-vault = trader quote claims + protocol fees.
fn assert_market_asset_conservation(svm: &LiteSVM, market: Pubkey, owners: &[Pubkey]) {
    let market_state = load_market(svm, market);
    let (_, base_vault, quote_vault) = derive_market_vault_addresses(
        &outcomia::id(),
        &market,
        &market_state.base_mint,
        &market_state.quote_mint,
    );
    let (base_claims, quote_claims) = aggregate_market_claims(svm, market, owners);
    let market_fees_address = outcomia::derive_market_fees_pda(&outcomia::id(), &market).0;
    let protocol_quote_fees =
        u128::from(load_market_fees(svm, market_fees_address).accrued_quote_fees);

    assert_eq!(
        u128::from(token_balance(svm, base_vault)),
        base_claims,
        "base vault does not back all trader claims"
    );
    assert_eq!(
        u128::from(token_balance(svm, quote_vault)),
        quote_claims
            .checked_add(protocol_quote_fees)
            .expect("quote claims plus protocol fees overflowed"),
        "quote vault does not back trader claims plus protocol fees"
    );
}

fn store_trader_balance(
    svm: &mut LiteSVM,
    address: Pubkey,
    state: &outcomia::state::TraderBalance,
) {
    let mut account = svm.get_account(&address).unwrap();
    let mut data = Vec::new();
    state.try_serialize(&mut data).unwrap();
    account.data = data;
    svm.set_account(address, account).unwrap();
}

/// Replaces one test ledger with small exact values so settlement assertions
/// do not depend on the broad balances used by general order-placement tests.
fn set_trader_balance(
    svm: &mut LiteSVM,
    market: Pubkey,
    owner: Pubkey,
    base_free: u64,
    base_locked: u64,
    quote_free: u64,
    quote_locked: u64,
) -> Pubkey {
    let address = ensure_trader_balance(svm, market, owner);
    let mut balance = load_trader_balance(svm, market, owner);
    balance.base_free = base_free;
    balance.base_locked = base_locked;
    balance.quote_free = quote_free;
    balance.quote_locked = quote_locked;
    store_trader_balance(svm, address, &balance);
    address
}

fn load_price_level(svm: &LiteSVM, address: Pubkey) -> outcomia::state::PriceLevel {
    let account = svm.get_account(&address).unwrap();
    let mut data: &[u8] = &account.data;

    outcomia::state::PriceLevel::try_deserialize(&mut data).unwrap()
}

fn send_match_limit_order(
    svm: &mut LiteSVM,
    taker: &Keypair,
    market: Pubkey,
    maker_order: Pubkey,
    taker_side: outcomia::state::OrderSide,
    limit_price: u64,
    quantity: u64,
) -> litesvm::types::TransactionResult {
    send_match_limit_order_with_removal_accounts(
        svm,
        taker,
        market,
        maker_order,
        taker_side,
        limit_price,
        quantity,
        None,
        None,
        None,
    )
}

/// Sends one bounded match with the optional accounts needed only when the
/// maker is removed from its FIFO queue or its price level becomes empty.
#[allow(clippy::too_many_arguments)]
fn send_match_limit_order_with_removal_accounts(
    svm: &mut LiteSVM,
    taker: &Keypair,
    market: Pubkey,
    maker_order: Pubkey,
    taker_side: outcomia::state::OrderSide,
    limit_price: u64,
    quantity: u64,
    next_order: Option<Pubkey>,
    worse_level: Option<Pubkey>,
    level_rent_recipient: Option<Pubkey>,
) -> litesvm::types::TransactionResult {
    let maker = load_order(svm, maker_order);
    let maker_balance =
        outcomia::derive_trader_balance_pda(&outcomia::id(), &market, &maker.owner).0;
    let taker_balance = ensure_trader_balance(svm, market, taker.pubkey());
    let protocol_config = protocol_config_address();
    let market_fees = outcomia::derive_market_fees_pda(&outcomia::id(), &market).0;

    let instruction = Instruction::new_with_bytes(
        outcomia::id(),
        &outcomia::instruction::MatchLimitOrder {
            taker_side,
            limit_price,
            quantity,
            expected_fee_bps: configured_fee(svm),
        }
        .data(),
        outcomia::accounts::MatchLimitOrder {
            taker: taker.pubkey(),
            market,
            protocol_config,
            market_fees,
            maker_order,
            maker_price_level: maker.price_level,
            next_order,
            worse_level,
            level_rent_recipient,
            maker_balance,
            taker_balance,
        }
        .to_account_metas(None),
    );
    let message = Message::new_with_blockhash(
        &[instruction],
        Some(&taker.pubkey()),
        &svm.latest_blockhash(),
    );
    let transaction =
        VersionedTransaction::try_new(VersionedMessage::Legacy(message), &[taker]).unwrap();

    svm.send_transaction(transaction)
}

/// One client-planned match instruction in a larger atomic transaction.
/// `quantity` is the taker remainder immediately before this fill, matching
/// the browser planner's `taker_quantity_before_fill` contract.
#[derive(Clone, Copy)]
struct BatchMatchStep {
    maker_order: Pubkey,
    taker_side: outcomia::state::OrderSide,
    limit_price: u64,
    quantity: u64,
    next_order: Option<Pubkey>,
    worse_level: Option<Pubkey>,
    level_rent_recipient: Option<Pubkey>,
}

/// Sends several independently validated matches in one Solana transaction.
/// Solana's transaction boundary is the safety property under test: if a later
/// instruction fails, every earlier account mutation must be rolled back.
fn send_match_limit_order_batch(
    svm: &mut LiteSVM,
    taker: &Keypair,
    market: Pubkey,
    steps: &[BatchMatchStep],
) -> litesvm::types::TransactionResult {
    let taker_balance = ensure_trader_balance(svm, market, taker.pubkey());
    let protocol_config = protocol_config_address();
    let market_fees = outcomia::derive_market_fees_pda(&outcomia::id(), &market).0;
    let instructions = steps
        .iter()
        .map(|step| {
            let maker = load_order(svm, step.maker_order);
            let maker_balance =
                outcomia::derive_trader_balance_pda(&outcomia::id(), &market, &maker.owner).0;

            Instruction::new_with_bytes(
                outcomia::id(),
                &outcomia::instruction::MatchLimitOrder {
                    taker_side: step.taker_side,
                    limit_price: step.limit_price,
                    quantity: step.quantity,
                    expected_fee_bps: configured_fee(svm),
                }
                .data(),
                outcomia::accounts::MatchLimitOrder {
                    taker: taker.pubkey(),
                    market,
                    protocol_config,
                    market_fees,
                    maker_order: step.maker_order,
                    maker_price_level: maker.price_level,
                    next_order: step.next_order,
                    worse_level: step.worse_level,
                    level_rent_recipient: step.level_rent_recipient,
                    maker_balance,
                    taker_balance,
                }
                .to_account_metas(None),
            )
        })
        .collect::<Vec<_>>();
    let message = Message::new_with_blockhash(
        &instructions,
        Some(&taker.pubkey()),
        &svm.latest_blockhash(),
    );
    let transaction =
        VersionedTransaction::try_new(VersionedMessage::Legacy(message), &[taker]).unwrap();

    svm.send_transaction(transaction)
}

const MATCH_PRICE: u64 = 25_000_000;
const MATCH_MAKER_QUANTITY: u64 = 5_000_000;
const MATCH_TAKER_QUANTITY: u64 = 2_000_000;

struct MatchFixture {
    svm: LiteSVM,
    maker: Keypair,
    taker: Keypair,
    market: Pubkey,
    maker_order: Pubkey,
    price_level: Pubkey,
    maker_balance: Pubkey,
    taker_balance: Pubkey,
}

/// Creates one best maker order and replaces the broad order-flow fixture
/// balances with small, auditable values tailored to settlement assertions.
fn setup_partial_match(maker_side: outcomia::state::OrderSide) -> MatchFixture {
    let ActiveMarketFixture {
        mut svm,
        payer: maker,
        market,
        ..
    } = setup_active_market(6, 1_000_000, 1_000_000);

    let (maker_order, placement_result) = send_insert_limit_order(
        &mut svm,
        &maker,
        market,
        maker_side,
        MATCH_PRICE,
        MATCH_MAKER_QUANTITY,
        None,
        None,
    );
    assert!(
        placement_result.is_ok(),
        "maker placement failed: {placement_result:?}"
    );

    let taker = Keypair::new();
    svm.airdrop(&taker.pubkey(), 1_000_000_000).unwrap();

    let maker_balance =
        outcomia::derive_trader_balance_pda(&outcomia::id(), &market, &maker.pubkey()).0;
    let taker_balance = ensure_trader_balance(&mut svm, market, taker.pubkey());
    let mut maker_ledger = load_trader_balance(&svm, market, maker.pubkey());
    let mut taker_ledger = load_trader_balance(&svm, market, taker.pubkey());

    maker_ledger.base_free = 0;
    maker_ledger.base_locked = 0;
    maker_ledger.quote_free = 0;
    maker_ledger.quote_locked = 0;
    taker_ledger.base_free = 0;
    taker_ledger.base_locked = 0;
    taker_ledger.quote_free = 0;
    taker_ledger.quote_locked = 0;

    match maker_side {
        outcomia::state::OrderSide::Ask => {
            maker_ledger.base_locked = MATCH_MAKER_QUANTITY;
            taker_ledger.quote_free = 100_000_000;
        }
        outcomia::state::OrderSide::Bid => {
            maker_ledger.quote_locked = 125_000_000;
            taker_ledger.base_free = 10_000_000;
        }
    }

    store_trader_balance(&mut svm, maker_balance, &maker_ledger);
    store_trader_balance(&mut svm, taker_balance, &taker_ledger);
    back_market_claims(&mut svm, market, &[maker.pubkey(), taker.pubkey()]);
    assert_market_asset_conservation(&svm, market, &[maker.pubkey(), taker.pubkey()]);

    let price_level = load_order(&svm, maker_order).price_level;

    MatchFixture {
        svm,
        maker,
        taker,
        market,
        maker_order,
        price_level,
        maker_balance,
        taker_balance,
    }
}

fn account_data_snapshot(svm: &LiteSVM, addresses: &[Pubkey]) -> Vec<Vec<u8>> {
    addresses
        .iter()
        .map(|address| svm.get_account(address).unwrap().data)
        .collect()
}

#[test]
fn market_and_order_flow() {
    let program_id = outcomia::id();
    let payer = Keypair::new();
    let mut svm = LiteSVM::new();
    let base_mint = create_test_mint(&mut svm, 9);
    let quote_mint = create_test_mint(&mut svm, 6);

    svm.add_program(program_id, PROGRAM_BYTES).unwrap();
    svm.airdrop(&payer.pubkey(), 1_000_000_000).unwrap();
    store_admin_record(
        &mut svm,
        payer.pubkey(),
        outcomia::state::AdminStatus::Active,
    );

    let (market, result) = send_initialize_market(&mut svm, &payer, base_mint, quote_mint);

    assert!(result.is_ok(), "initialization failed: {result:?}");

    let market_account = svm.get_account(&market).unwrap();
    let mut market_data: &[u8] = &market_account.data;
    let market_state = outcomia::state::Market::try_deserialize(&mut market_data).unwrap();
    assert_eq!(market_state.authority, payer.pubkey());
    assert_eq!(market_state.status, outcomia::state::MarketStatus::Active);
    assert_eq!(market_state.next_order_id, 1);

    let (order, result) = send_initial_limit_order(
        &mut svm,
        &payer,
        market,
        TEST_ORDER_PRICE,
        TEST_ORDER_QUANTITY,
    );
    assert!(result.is_ok(), "order placement failed: {result:?}");

    let order_account = svm.get_account(&order).unwrap();
    let mut order_data: &[u8] = &order_account.data;
    let order_state = outcomia::state::Order::try_deserialize(&mut order_data).unwrap();

    assert_eq!(order_state.owner, payer.pubkey());
    assert_eq!(order_state.market, market);
    assert_eq!(order_state.order_id, 1);
    assert_eq!(order_state.side, outcomia::state::OrderSide::Bid);
    assert_eq!(order_state.price, TEST_ORDER_PRICE);
    assert_eq!(order_state.quantity, TEST_ORDER_QUANTITY);
    assert_eq!(order_state.remaining_quantity, TEST_ORDER_QUANTITY);
    assert_eq!(order_state.locked_collateral, 500_000);
    assert_eq!(order_state.status, outcomia::state::OrderStatus::Open);

    let market_account = svm.get_account(&market).unwrap();
    let mut market_data: &[u8] = &market_account.data;
    let market_state = outcomia::state::Market::try_deserialize(&mut market_data).unwrap();
    assert_eq!(market_state.next_order_id, 2);
}

#[test]
fn ask_order_locks_base_collateral() {
    let ActiveMarketFixture {
        mut svm,
        payer,
        market,
        base_mint,
        vault_authority,
        base_vault,
        ..
    } = setup_active_market(9, TEST_PRICE_TICK_SIZE, TEST_QUANTITY_LOT_SIZE);
    let starting_balance = TEST_ORDER_QUANTITY + TEST_QUANTITY_LOT_SIZE;
    let trader_base =
        create_test_token_account(&mut svm, base_mint, payer.pubkey(), starting_balance);

    let (order, result) = send_initial_limit_order_with_collateral(
        &mut svm,
        &payer,
        market,
        outcomia::state::OrderSide::Ask,
        TEST_ORDER_PRICE,
        TEST_ORDER_QUANTITY,
        base_mint,
        trader_base,
        vault_authority,
        base_vault,
    );

    assert!(result.is_ok(), "ask placement failed: {result:?}");
    // Placement no longer moves SPL tokens; it reserves deposited ledger funds.
    assert_eq!(token_balance(&svm, trader_base), starting_balance);
    assert_eq!(token_balance(&svm, base_vault), 0);
    let balance = load_trader_balance(&svm, market, payer.pubkey());
    assert_eq!(balance.base_locked, TEST_ORDER_QUANTITY);
    assert_eq!(balance.base_free, u64::MAX / 4 - TEST_ORDER_QUANTITY);
    assert_eq!(
        load_order(&svm, order).locked_collateral,
        TEST_ORDER_QUANTITY
    );
}

#[test]
fn bid_order_locks_quote_collateral() {
    let ActiveMarketFixture {
        mut svm,
        payer,
        market,
        quote_mint,
        vault_authority,
        quote_vault,
        ..
    } = setup_active_market(9, TEST_PRICE_TICK_SIZE, TEST_QUANTITY_LOT_SIZE);
    let expected_quote_collateral = 500_000;
    let starting_balance = expected_quote_collateral + 100_000;
    let trader_quote =
        create_test_token_account(&mut svm, quote_mint, payer.pubkey(), starting_balance);

    let (order, result) = send_initial_limit_order_with_collateral(
        &mut svm,
        &payer,
        market,
        outcomia::state::OrderSide::Bid,
        TEST_ORDER_PRICE,
        TEST_ORDER_QUANTITY,
        quote_mint,
        trader_quote,
        vault_authority,
        quote_vault,
    );

    assert!(result.is_ok(), "bid placement failed: {result:?}");
    assert_eq!(token_balance(&svm, trader_quote), starting_balance);
    assert_eq!(token_balance(&svm, quote_vault), 0);
    let balance = load_trader_balance(&svm, market, payer.pubkey());
    assert_eq!(balance.quote_locked, expected_quote_collateral);
    assert_eq!(balance.quote_free, u64::MAX / 4 - expected_quote_collateral);
    assert_eq!(
        load_order(&svm, order).locked_collateral,
        expected_quote_collateral
    );
}

#[test]
fn corrupted_trader_balance_market_is_rejected_atomically() {
    let ActiveMarketFixture {
        mut svm,
        payer,
        market,
        base_mint,
        vault_authority,
        base_vault,
        ..
    } = setup_active_market(9, TEST_PRICE_TICK_SIZE, TEST_QUANTITY_LOT_SIZE);
    let trader_base =
        create_test_token_account(&mut svm, base_mint, payer.pubkey(), TEST_ORDER_QUANTITY);
    let balance_address = ensure_trader_balance(&mut svm, market, payer.pubkey());
    let mut balance = load_trader_balance(&svm, market, payer.pubkey());
    balance.market = Pubkey::new_unique();
    store_trader_balance(&mut svm, balance_address, &balance);

    let (order, result) = send_initial_limit_order_with_collateral(
        &mut svm,
        &payer,
        market,
        outcomia::state::OrderSide::Bid,
        TEST_ORDER_PRICE,
        TEST_ORDER_QUANTITY,
        base_mint,
        trader_base,
        vault_authority,
        base_vault,
    );

    assert!(result.is_err(), "corrupted balance market was accepted");
    assert!(svm.get_account(&order).is_none());
    assert_eq!(load_market(&svm, market).next_order_id, 1);
    assert_eq!(token_balance(&svm, trader_base), TEST_ORDER_QUANTITY);
    assert_eq!(token_balance(&svm, base_vault), 0);
}

#[test]
fn corrupted_trader_balance_owner_is_rejected() {
    let ActiveMarketFixture {
        mut svm,
        payer,
        market,
        quote_mint,
        vault_authority,
        quote_vault,
        ..
    } = setup_active_market(9, TEST_PRICE_TICK_SIZE, TEST_QUANTITY_LOT_SIZE);
    let other_owner = Pubkey::new_unique();
    let required_collateral = 500_000;
    let trader_quote =
        create_test_token_account(&mut svm, quote_mint, other_owner, required_collateral);
    let balance_address = ensure_trader_balance(&mut svm, market, payer.pubkey());
    let mut balance = load_trader_balance(&svm, market, payer.pubkey());
    balance.owner = other_owner;
    store_trader_balance(&mut svm, balance_address, &balance);

    let (order, result) = send_initial_limit_order_with_collateral(
        &mut svm,
        &payer,
        market,
        outcomia::state::OrderSide::Bid,
        TEST_ORDER_PRICE,
        TEST_ORDER_QUANTITY,
        quote_mint,
        trader_quote,
        vault_authority,
        quote_vault,
    );

    assert!(result.is_err(), "corrupted balance owner was accepted");
    assert!(svm.get_account(&order).is_none());
    assert_eq!(load_market(&svm, market).next_order_id, 1);
    assert_eq!(token_balance(&svm, trader_quote), required_collateral);
    assert_eq!(token_balance(&svm, quote_vault), 0);
}

#[test]
fn insufficient_collateral_is_rejected_atomically() {
    let ActiveMarketFixture {
        mut svm,
        payer,
        market,
        quote_mint,
        vault_authority,
        quote_vault,
        ..
    } = setup_active_market(9, TEST_PRICE_TICK_SIZE, TEST_QUANTITY_LOT_SIZE);
    let available_collateral = 499_999;
    let trader_quote =
        create_test_token_account(&mut svm, quote_mint, payer.pubkey(), available_collateral);
    let balance_address = ensure_trader_balance(&mut svm, market, payer.pubkey());
    let mut balance = load_trader_balance(&svm, market, payer.pubkey());
    balance.quote_free = available_collateral;
    store_trader_balance(&mut svm, balance_address, &balance);

    let (order, result) = send_initial_limit_order_with_collateral(
        &mut svm,
        &payer,
        market,
        outcomia::state::OrderSide::Bid,
        TEST_ORDER_PRICE,
        TEST_ORDER_QUANTITY,
        quote_mint,
        trader_quote,
        vault_authority,
        quote_vault,
    );

    assert!(result.is_err(), "order accepted insufficient collateral");
    assert!(svm.get_account(&order).is_none());
    assert_eq!(load_market(&svm, market).next_order_id, 1);
    assert_eq!(token_balance(&svm, trader_quote), available_collateral);
    assert_eq!(token_balance(&svm, quote_vault), 0);
}

#[test]
fn locked_balance_overflow_is_rejected_atomically() {
    let ActiveMarketFixture {
        mut svm,
        payer,
        market,
        quote_mint,
        vault_authority,
        quote_vault,
        ..
    } = setup_active_market(9, TEST_PRICE_TICK_SIZE, TEST_QUANTITY_LOT_SIZE);
    let required_collateral = 500_000;
    let trader_quote =
        create_test_token_account(&mut svm, quote_mint, payer.pubkey(), required_collateral);
    let noncanonical_vault = create_test_token_account(&mut svm, quote_mint, vault_authority, 0);
    let balance_address = ensure_trader_balance(&mut svm, market, payer.pubkey());
    let mut balance = load_trader_balance(&svm, market, payer.pubkey());
    balance.quote_locked = u64::MAX;
    store_trader_balance(&mut svm, balance_address, &balance);

    let (order, result) = send_initial_limit_order_with_collateral(
        &mut svm,
        &payer,
        market,
        outcomia::state::OrderSide::Bid,
        TEST_ORDER_PRICE,
        TEST_ORDER_QUANTITY,
        quote_mint,
        trader_quote,
        vault_authority,
        noncanonical_vault,
    );

    assert!(result.is_err(), "locked-balance overflow was accepted");
    assert!(svm.get_account(&order).is_none());
    assert_eq!(load_market(&svm, market).next_order_id, 1);
    assert_eq!(token_balance(&svm, trader_quote), required_collateral);
    assert_eq!(token_balance(&svm, noncanonical_vault), 0);
    assert_eq!(token_balance(&svm, quote_vault), 0);
}

#[test]
fn pause_and_unpause_market() {
    let program_id = outcomia::id();
    let payer = Keypair::new();
    let mut svm = LiteSVM::new();
    let base_mint = create_test_mint(&mut svm, 9);
    let quote_mint = create_test_mint(&mut svm, 6);

    svm.add_program(program_id, PROGRAM_BYTES).unwrap();
    svm.airdrop(&payer.pubkey(), 1_000_000_000).unwrap();
    store_admin_record(
        &mut svm,
        payer.pubkey(),
        outcomia::state::AdminStatus::Active,
    );

    let (market, result) = send_initialize_market(&mut svm, &payer, base_mint, quote_mint);

    assert!(result.is_ok(), "initialization failed: {result:?}");

    let pause_ix = Instruction::new_with_bytes(
        program_id,
        &outcomia::instruction::PauseMarket {}.data(),
        outcomia::accounts::PauseMarket {
            authority: payer.pubkey(),
            market,
        }
        .to_account_metas(None),
    );

    let blockhash = svm.latest_blockhash();
    let msg = Message::new_with_blockhash(&[pause_ix], Some(&payer.pubkey()), &blockhash);
    let tx = VersionedTransaction::try_new(VersionedMessage::Legacy(msg), &[&payer]).unwrap();
    let pause_result = svm.send_transaction(tx);
    assert!(pause_result.is_ok());
    let paused =
        support::events::single_event::<outcomia::events::MarketStatusChangedEvent>(&pause_result);
    assert_eq!(paused.market, market);
    assert_eq!(paused.authority, payer.pubkey());
    assert_eq!(paused.status, outcomia::state::MarketStatus::Paused);

    let market_account = svm.get_account(&market).unwrap();
    let mut market_data: &[u8] = &market_account.data;
    let market_state = outcomia::state::Market::try_deserialize(&mut market_data).unwrap();
    assert_eq!(market_state.status, outcomia::state::MarketStatus::Paused);

    let unpause_ix = Instruction::new_with_bytes(
        program_id,
        &outcomia::instruction::UnpauseMarket {}.data(),
        outcomia::accounts::UnpauseMarket {
            authority: payer.pubkey(),
            market,
        }
        .to_account_metas(None),
    );

    let blockhash = svm.latest_blockhash();
    let msg = Message::new_with_blockhash(&[unpause_ix], Some(&payer.pubkey()), &blockhash);
    let tx = VersionedTransaction::try_new(VersionedMessage::Legacy(msg), &[&payer]).unwrap();
    let unpause_result = svm.send_transaction(tx);
    assert!(unpause_result.is_ok());
    let active = support::events::single_event::<outcomia::events::MarketStatusChangedEvent>(
        &unpause_result,
    );
    assert_eq!(active.market, market);
    assert_eq!(active.authority, payer.pubkey());
    assert_eq!(active.status, outcomia::state::MarketStatus::Active);

    let market_account = svm.get_account(&market).unwrap();
    let mut market_data: &[u8] = &market_account.data;
    let market_state = outcomia::state::Market::try_deserialize(&mut market_data).unwrap();
    assert_eq!(market_state.status, outcomia::state::MarketStatus::Active);
}

#[test]
fn place_order_fails_when_market_is_paused() {
    let program_id = outcomia::id();
    let payer = Keypair::new();
    let mut svm = LiteSVM::new();
    let base_mint = create_test_mint(&mut svm, 9);
    let quote_mint = create_test_mint(&mut svm, 6);

    svm.add_program(program_id, PROGRAM_BYTES).unwrap();
    svm.airdrop(&payer.pubkey(), 1_000_000_000).unwrap();
    store_admin_record(
        &mut svm,
        payer.pubkey(),
        outcomia::state::AdminStatus::Active,
    );

    let (market, result) = send_initialize_market(&mut svm, &payer, base_mint, quote_mint);

    assert!(result.is_ok(), "initialization failed: {result:?}");

    let pause_ix = Instruction::new_with_bytes(
        program_id,
        &outcomia::instruction::PauseMarket {}.data(),
        outcomia::accounts::PauseMarket {
            authority: payer.pubkey(),
            market,
        }
        .to_account_metas(None),
    );

    let blockhash = svm.latest_blockhash();
    let msg = Message::new_with_blockhash(&[pause_ix], Some(&payer.pubkey()), &blockhash);
    let tx = VersionedTransaction::try_new(VersionedMessage::Legacy(msg), &[&payer]).unwrap();
    assert!(svm.send_transaction(tx).is_ok());

    let (vault_authority, _, quote_vault) =
        derive_market_vault_addresses(&program_id, &market, &base_mint, &quote_mint);
    let trader_quote = create_test_token_account(&mut svm, quote_mint, payer.pubkey(), 500_000);
    let trader_balance_before = token_balance(&svm, trader_quote);
    let vault_balance_before = token_balance(&svm, quote_vault);

    let (order, result) = send_initial_limit_order_with_collateral(
        &mut svm,
        &payer,
        market,
        outcomia::state::OrderSide::Bid,
        TEST_ORDER_PRICE,
        TEST_ORDER_QUANTITY,
        quote_mint,
        trader_quote,
        vault_authority,
        quote_vault,
    );

    assert!(result.is_err(), "paused market accepted an order");
    assert!(svm.get_account(&order).is_none());
    assert_eq!(load_market(&svm, market).next_order_id, 1);
    assert_eq!(token_balance(&svm, trader_quote), trader_balance_before);
    assert_eq!(token_balance(&svm, quote_vault), vault_balance_before);
}

#[test]
fn valid_mints_initialize_market() {
    let payer = Keypair::new();
    let mut svm = LiteSVM::new();

    svm.add_program(outcomia::id(), PROGRAM_BYTES).unwrap();
    svm.airdrop(&payer.pubkey(), 1_000_000_000).unwrap();
    store_admin_record(
        &mut svm,
        payer.pubkey(),
        outcomia::state::AdminStatus::Active,
    );

    let base_mint = create_test_mint(&mut svm, 9);
    let quote_mint = create_test_mint(&mut svm, 6);

    let (market, result) = send_initialize_market(&mut svm, &payer, base_mint, quote_mint);

    assert!(result.is_ok(), "initialization failed: {result:?}");

    let (_, base_vault, quote_vault) =
        derive_market_vault_addresses(&outcomia::id(), &market, &base_mint, &quote_mint);
    let (market_fees, market_fees_bump) =
        outcomia::derive_market_fees_pda(&outcomia::id(), &market);
    let fee_state = load_market_fees(&svm, market_fees);

    assert_eq!(fee_state.market, market);
    assert_eq!(fee_state.quote_mint, quote_mint);
    assert_eq!(fee_state.accrued_quote_fees, 0);
    assert_eq!(fee_state.bump, market_fees_bump);

    let event = support::events::single_event::<outcomia::events::MarketInitializedEvent>(&result);
    assert_eq!(event.market, market);
    assert_eq!(event.market_fees, market_fees);
    assert_eq!(event.authority, payer.pubkey());
    assert_eq!(event.base_mint, base_mint);
    assert_eq!(event.quote_mint, quote_mint);
    assert_eq!(event.base_vault, base_vault);
    assert_eq!(event.quote_vault, quote_vault);
    assert_eq!(event.price_tick_size, TEST_PRICE_TICK_SIZE);
    assert_eq!(event.quantity_lot_size, TEST_QUANTITY_LOT_SIZE);
}

#[test]
fn non_mint_account_is_rejected() {
    let payer = Keypair::new();
    let mut svm = LiteSVM::new();

    svm.add_program(outcomia::id(), PROGRAM_BYTES).unwrap();
    svm.airdrop(&payer.pubkey(), 1_000_000_000).unwrap();
    store_admin_record(
        &mut svm,
        payer.pubkey(),
        outcomia::state::AdminStatus::Active,
    );

    let fake_base_mint = Pubkey::new_unique();
    svm.airdrop(&fake_base_mint, 1_000_000).unwrap();

    let quote_mint = create_test_mint(&mut svm, 6);

    let (_, result) = send_initialize_market(&mut svm, &payer, fake_base_mint, quote_mint);

    assert!(result.is_err(), "non-mint account was accepted");
}

#[test]
fn identical_base_and_quote_mints_are_rejected() {
    let payer = Keypair::new();
    let mut svm = LiteSVM::new();

    svm.add_program(outcomia::id(), PROGRAM_BYTES).unwrap();
    svm.airdrop(&payer.pubkey(), 1_000_000_000).unwrap();
    store_admin_record(
        &mut svm,
        payer.pubkey(),
        outcomia::state::AdminStatus::Active,
    );

    let mint = create_test_mint(&mut svm, 6);

    let (_, result) = send_initialize_market(&mut svm, &payer, mint, mint);

    assert!(result.is_err(), "identical mints were accepted");
}

#[test]
fn market_stores_base_and_quote_mints() {
    let payer = Keypair::new();
    let mut svm = LiteSVM::new();

    svm.add_program(outcomia::id(), PROGRAM_BYTES).unwrap();
    svm.airdrop(&payer.pubkey(), 1_000_000_000).unwrap();
    store_admin_record(
        &mut svm,
        payer.pubkey(),
        outcomia::state::AdminStatus::Active,
    );

    let base_mint = create_test_mint(&mut svm, 9);
    let quote_mint = create_test_mint(&mut svm, 6);

    let result = send_initialize_market(&mut svm, &payer, base_mint, quote_mint);

    assert!(result.1.is_ok());

    let (market, _) = Pubkey::find_program_address(
        &[
            outcomia::constants::MARKET_SEED,
            base_mint.as_ref(),
            quote_mint.as_ref(),
        ],
        &outcomia::id(),
    );

    let account = svm.get_account(&market).unwrap();
    let mut data: &[u8] = &account.data;

    let state = outcomia::state::Market::try_deserialize(&mut data).unwrap();

    assert_eq!(state.base_mint, base_mint);
    assert_eq!(state.quote_mint, quote_mint);
}

#[test]
fn non_admin_cannot_initialize_market() {
    let payer = Keypair::new();
    let mut svm = LiteSVM::new();

    svm.add_program(outcomia::id(), PROGRAM_BYTES).unwrap();
    svm.airdrop(&payer.pubkey(), 1_000_000_000).unwrap();

    let base_mint = create_test_mint(&mut svm, 9);
    let quote_mint = create_test_mint(&mut svm, 6);

    let (_, result) = send_initialize_market(&mut svm, &payer, base_mint, quote_mint);

    assert!(result.is_err(), "non-admin initialized a market");
}

#[test]
fn disabled_admin_cannot_initialize_market() {
    let payer = Keypair::new();
    let mut svm = LiteSVM::new();

    svm.add_program(outcomia::id(), PROGRAM_BYTES).unwrap();
    svm.airdrop(&payer.pubkey(), 1_000_000_000).unwrap();
    store_admin_record(
        &mut svm,
        payer.pubkey(),
        outcomia::state::AdminStatus::Disabled,
    );

    let base_mint = create_test_mint(&mut svm, 9);
    let quote_mint = create_test_mint(&mut svm, 6);

    let (_, result) = send_initialize_market(&mut svm, &payer, base_mint, quote_mint);

    assert!(result.is_err(), "disabled admin initialized a market");
}

#[test]
fn zero_price_tick_size_is_rejected() {
    let payer = Keypair::new();
    let mut svm = LiteSVM::new();
    svm.add_program(outcomia::id(), PROGRAM_BYTES).unwrap();
    svm.airdrop(&payer.pubkey(), 1_000_000_000).unwrap();
    store_admin_record(
        &mut svm,
        payer.pubkey(),
        outcomia::state::AdminStatus::Active,
    );
    let base_mint = create_test_mint(&mut svm, 9);
    let quote_mint = create_test_mint(&mut svm, 6);

    let (market, result) = send_initialize_market_with_config(
        &mut svm,
        &payer,
        base_mint,
        quote_mint,
        0,
        TEST_QUANTITY_LOT_SIZE,
    );

    assert!(result.is_err(), "zero price tick size was accepted");
    assert!(svm.get_account(&market).is_none());
    let (_, base_vault, quote_vault) =
        derive_market_vault_addresses(&outcomia::id(), &market, &base_mint, &quote_mint);
    assert!(svm.get_account(&base_vault).is_none());
    assert!(svm.get_account(&quote_vault).is_none());
}

#[test]
fn zero_quantity_lot_size_is_rejected() {
    let payer = Keypair::new();
    let mut svm = LiteSVM::new();
    svm.add_program(outcomia::id(), PROGRAM_BYTES).unwrap();
    svm.airdrop(&payer.pubkey(), 1_000_000_000).unwrap();
    store_admin_record(
        &mut svm,
        payer.pubkey(),
        outcomia::state::AdminStatus::Active,
    );
    let base_mint = create_test_mint(&mut svm, 9);
    let quote_mint = create_test_mint(&mut svm, 6);

    let (market, result) = send_initialize_market_with_config(
        &mut svm,
        &payer,
        base_mint,
        quote_mint,
        TEST_PRICE_TICK_SIZE,
        0,
    );

    assert!(result.is_err(), "zero quantity lot size was accepted");
    assert!(svm.get_account(&market).is_none());
    let (_, base_vault, quote_vault) =
        derive_market_vault_addresses(&outcomia::id(), &market, &base_mint, &quote_mint);
    assert!(svm.get_account(&base_vault).is_none());
    assert!(svm.get_account(&quote_vault).is_none());
}

/// With 9 base decimals, tick 1 and lot 1, a one-atom remainder at any
/// realistic price is worth zero quote atoms and could never be filled. Market
/// creation must reject such increments atomically and accept the exact
/// boundary of one whole base token (tick * lot == 10^9).
#[test]
fn increments_below_one_whole_base_token_are_rejected() {
    let payer = Keypair::new();
    let mut svm = LiteSVM::new();
    svm.add_program(outcomia::id(), PROGRAM_BYTES).unwrap();
    svm.airdrop(&payer.pubkey(), 1_000_000_000).unwrap();
    store_admin_record(
        &mut svm,
        payer.pubkey(),
        outcomia::state::AdminStatus::Active,
    );
    let base_mint = create_test_mint(&mut svm, 9);
    let quote_mint = create_test_mint(&mut svm, 6);

    for (tick, lot) in [(1, 1), (10_000, 99_999)] {
        let (market, result) =
            send_initialize_market_with_config(&mut svm, &payer, base_mint, quote_mint, tick, lot);

        let failure = result.expect_err("increments below 10^9 were accepted");
        assert!(
            failure
                .meta
                .logs
                .iter()
                .any(|line| line.contains("SpotIncrementsTooFine")),
            "tick {tick} * lot {lot} failed for another reason: {:?}",
            failure.meta.logs
        );
        assert!(svm.get_account(&market).is_none());
        let (_, base_vault, quote_vault) =
            derive_market_vault_addresses(&outcomia::id(), &market, &base_mint, &quote_mint);
        assert!(svm.get_account(&base_vault).is_none());
        assert!(svm.get_account(&quote_vault).is_none());
        svm.expire_blockhash();
    }

    let (market, result) = send_initialize_market_with_config(
        &mut svm, &payer, base_mint, quote_mint, 10_000, 100_000,
    );
    assert!(
        result.is_ok(),
        "boundary increments were rejected: {result:?}"
    );
    assert!(svm.get_account(&market).is_some());
}

#[test]
fn off_tick_price_is_rejected() {
    let ActiveMarketFixture {
        mut svm,
        payer,
        market,
        ..
    } = setup_active_market(9, TEST_PRICE_TICK_SIZE, TEST_QUANTITY_LOT_SIZE);

    let (order, result) = send_initial_limit_order(
        &mut svm,
        &payer,
        market,
        TEST_ORDER_PRICE + 1,
        TEST_ORDER_QUANTITY,
    );

    assert!(result.is_err(), "off-tick price was accepted");
    assert!(svm.get_account(&order).is_none());
}

#[test]
fn off_lot_quantity_is_rejected() {
    let ActiveMarketFixture {
        mut svm,
        payer,
        market,
        ..
    } = setup_active_market(9, TEST_PRICE_TICK_SIZE, TEST_QUANTITY_LOT_SIZE);

    let (order, result) = send_initial_limit_order(
        &mut svm,
        &payer,
        market,
        TEST_ORDER_PRICE,
        TEST_ORDER_QUANTITY + 1,
    );

    assert!(result.is_err(), "off-lot quantity was accepted");
    assert!(svm.get_account(&order).is_none());
}

/// New markets cannot have increments this fine, but markets created before
/// increment validation still can, so placement must keep rejecting orders
/// whose quote notional rounds to zero.
#[test]
fn zero_quote_notional_is_rejected() {
    let ActiveMarketFixture {
        mut svm,
        payer,
        market,
        ..
    } = setup_active_market(9, TEST_PRICE_TICK_SIZE, TEST_QUANTITY_LOT_SIZE);
    let mut legacy = load_market(&svm, market);
    legacy.price_tick_size = 1;
    legacy.quantity_lot_size = 1;
    store_market(&mut svm, market, &legacy);

    let (order, result) = send_initial_limit_order(&mut svm, &payer, market, 1, 1);

    assert!(result.is_err(), "zero quote notional was accepted");
    assert!(svm.get_account(&order).is_none());
}

#[test]
fn market_stores_price_configuration() {
    let ActiveMarketFixture { svm, market, .. } =
        setup_active_market(9, TEST_PRICE_TICK_SIZE, TEST_QUANTITY_LOT_SIZE);
    let account = svm.get_account(&market).unwrap();
    let mut data: &[u8] = &account.data;
    let state = outcomia::state::Market::try_deserialize(&mut data).unwrap();

    assert_eq!(state.base_decimals, 9);
    assert_eq!(state.quote_decimals, 6);
    assert_eq!(state.price_tick_size, TEST_PRICE_TICK_SIZE);
    assert_eq!(state.quantity_lot_size, TEST_QUANTITY_LOT_SIZE);
}

#[test]
fn market_initialization_creates_empty_canonical_vaults() {
    let payer = Keypair::new();
    let mut svm = LiteSVM::new();
    svm.add_program(outcomia::id(), PROGRAM_BYTES).unwrap();
    svm.airdrop(&payer.pubkey(), 1_000_000_000).unwrap();
    store_admin_record(
        &mut svm,
        payer.pubkey(),
        outcomia::state::AdminStatus::Active,
    );
    let base_mint = create_test_mint(&mut svm, 9);
    let quote_mint = create_test_mint(&mut svm, 6);

    let (market, result) = send_initialize_market(&mut svm, &payer, base_mint, quote_mint);
    assert!(result.is_ok(), "initialization failed: {result:?}");

    let (vault_authority, base_vault, quote_vault) =
        derive_market_vault_addresses(&outcomia::id(), &market, &base_mint, &quote_mint);
    let base_account = svm.get_account(&base_vault).unwrap();
    let quote_account = svm.get_account(&quote_vault).unwrap();
    assert_eq!(base_account.owner, anchor_spl::token::ID);
    assert_eq!(quote_account.owner, anchor_spl::token::ID);

    let base_state = SplTokenAccount::unpack(&base_account.data).unwrap();
    let quote_state = SplTokenAccount::unpack(&quote_account.data).unwrap();
    assert_eq!(base_state.mint, base_mint);
    assert_eq!(quote_state.mint, quote_mint);
    assert_eq!(base_state.owner, vault_authority);
    assert_eq!(quote_state.owner, vault_authority);
    assert_eq!(base_state.amount, 0);
    assert_eq!(quote_state.amount, 0);
}

#[test]
fn market_and_vaults_cannot_be_initialized_twice() {
    let payer = Keypair::new();
    let mut svm = LiteSVM::new();
    svm.add_program(outcomia::id(), PROGRAM_BYTES).unwrap();
    svm.airdrop(&payer.pubkey(), 1_000_000_000).unwrap();
    store_admin_record(
        &mut svm,
        payer.pubkey(),
        outcomia::state::AdminStatus::Active,
    );
    let base_mint = create_test_mint(&mut svm, 9);
    let quote_mint = create_test_mint(&mut svm, 6);

    let (_, first) = send_initialize_market(&mut svm, &payer, base_mint, quote_mint);
    assert!(first.is_ok(), "first initialization failed: {first:?}");

    svm.expire_blockhash();
    let (_, second) = send_initialize_market(&mut svm, &payer, base_mint, quote_mint);
    assert!(second.is_err(), "market and vaults initialized twice");
}

#[test]
fn noncanonical_vault_address_is_rejected() {
    let payer = Keypair::new();
    let mut svm = LiteSVM::new();
    let program_id = outcomia::id();
    svm.add_program(program_id, PROGRAM_BYTES).unwrap();
    svm.airdrop(&payer.pubkey(), 1_000_000_000).unwrap();
    store_admin_record(
        &mut svm,
        payer.pubkey(),
        outcomia::state::AdminStatus::Active,
    );
    let base_mint = create_test_mint(&mut svm, 9);
    let quote_mint = create_test_mint(&mut svm, 6);
    let (market, _) = Pubkey::find_program_address(
        &[
            outcomia::constants::MARKET_SEED,
            base_mint.as_ref(),
            quote_mint.as_ref(),
        ],
        &program_id,
    );
    let (admin_record, _) = Pubkey::find_program_address(
        &[outcomia::constants::ADMIN_SEED, payer.pubkey().as_ref()],
        &program_id,
    );
    let (market_fees, _) = outcomia::derive_market_fees_pda(&program_id, &market);
    let (vault_authority, _base_vault, quote_vault) =
        derive_market_vault_addresses(&program_id, &market, &base_mint, &quote_mint);
    let noncanonical_base_vault = Pubkey::new_unique();
    let instruction = Instruction::new_with_bytes(
        program_id,
        &outcomia::instruction::InitializeMarket {
            price_tick_size: TEST_PRICE_TICK_SIZE,
            quantity_lot_size: TEST_QUANTITY_LOT_SIZE,
        }
        .data(),
        outcomia::accounts::InitializeMarket {
            authority: payer.pubkey(),
            admin_record,
            market,
            market_fees,
            base_mint,
            quote_mint,
            vault_authority,
            base_vault: noncanonical_base_vault,
            quote_vault,
            token_program: anchor_spl::token::ID,
            system_program: system_program::ID,
        }
        .to_account_metas(None),
    );
    let message = Message::new_with_blockhash(
        &[instruction],
        Some(&payer.pubkey()),
        &svm.latest_blockhash(),
    );
    let transaction =
        VersionedTransaction::try_new(VersionedMessage::Legacy(message), &[&payer]).unwrap();

    let result = svm.send_transaction(transaction);

    assert!(result.is_err(), "noncanonical base vault was accepted");
    assert!(svm.get_account(&market).is_none());
    assert!(svm.get_account(&noncanonical_base_vault).is_none());
    assert!(svm.get_account(&quote_vault).is_none());
}

#[test]
fn first_bid_creates_best_price_level_and_fifo_queue() {
    let ActiveMarketFixture {
        mut svm,
        payer,
        market,
        ..
    } = setup_active_market(9, TEST_PRICE_TICK_SIZE, TEST_QUANTITY_LOT_SIZE);

    let (order, result) = send_initial_limit_order(
        &mut svm,
        &payer,
        market,
        TEST_ORDER_PRICE,
        TEST_ORDER_QUANTITY,
    );

    assert!(result.is_ok(), "bid placement failed: {result:?}");

    let (price_level, expected_bump) = outcomia::derive_price_level_pda(
        &outcomia::id(),
        &market,
        outcomia::state::OrderSide::Bid,
        TEST_ORDER_PRICE,
    );

    let market_state = load_market(&svm, market);
    let level_state = load_price_level(&svm, price_level);
    let order_state = load_order(&svm, order);

    let event = support::events::single_event::<outcomia::events::OrderPlacedEvent>(&result);
    assert_eq!(event.market, market);
    assert_eq!(event.order, order);
    assert_eq!(event.order_id, order_state.order_id);
    assert_eq!(event.owner, payer.pubkey());
    assert_eq!(event.side, outcomia::state::OrderSide::Bid);
    assert_eq!(event.price, TEST_ORDER_PRICE);
    assert_eq!(event.quantity, TEST_ORDER_QUANTITY);
    assert_eq!(event.locked_collateral, order_state.locked_collateral);
    assert_eq!(event.price_level, price_level);

    assert_eq!(market_state.best_bid, Some(TEST_ORDER_PRICE));
    assert_eq!(market_state.best_ask, None);

    assert_eq!(level_state.market, market);
    assert_eq!(level_state.side, outcomia::state::OrderSide::Bid);
    assert_eq!(level_state.price, TEST_ORDER_PRICE);
    assert_eq!(level_state.better_price, None);
    assert_eq!(level_state.worse_price, None);
    assert_eq!(level_state.first_order, Some(order));
    assert_eq!(level_state.last_order, Some(order));
    assert_eq!(level_state.total_remaining_quantity, TEST_ORDER_QUANTITY);
    assert_eq!(level_state.order_count, 1);
    assert_eq!(level_state.rent_payer, payer.pubkey());
    assert_eq!(level_state.bump, expected_bump);

    assert_eq!(order_state.price_level, price_level);
    assert_eq!(order_state.previous_order, None);
    assert_eq!(order_state.next_order, None);
}

#[test]
fn first_ask_creates_best_price_level_and_fifo_queue() {
    let ActiveMarketFixture {
        mut svm,
        payer,
        market,
        base_mint,
        vault_authority,
        base_vault,
        ..
    } = setup_active_market(9, TEST_PRICE_TICK_SIZE, TEST_QUANTITY_LOT_SIZE);
    let trader_collateral =
        create_test_token_account(&mut svm, base_mint, payer.pubkey(), TEST_ORDER_QUANTITY);

    let (order, result) = send_initial_limit_order_with_collateral(
        &mut svm,
        &payer,
        market,
        outcomia::state::OrderSide::Ask,
        TEST_ORDER_PRICE,
        TEST_ORDER_QUANTITY,
        base_mint,
        trader_collateral,
        vault_authority,
        base_vault,
    );

    assert!(result.is_ok(), "ask placement failed: {result:?}");

    let (price_level, expected_bump) = outcomia::derive_price_level_pda(
        &outcomia::id(),
        &market,
        outcomia::state::OrderSide::Ask,
        TEST_ORDER_PRICE,
    );

    let market_state = load_market(&svm, market);
    let level_state = load_price_level(&svm, price_level);
    let order_state = load_order(&svm, order);

    assert_eq!(market_state.best_bid, None);
    assert_eq!(market_state.best_ask, Some(TEST_ORDER_PRICE));

    assert_eq!(level_state.market, market);
    assert_eq!(level_state.side, outcomia::state::OrderSide::Ask);
    assert_eq!(level_state.price, TEST_ORDER_PRICE);
    assert_eq!(level_state.better_price, None);
    assert_eq!(level_state.worse_price, None);
    assert_eq!(level_state.first_order, Some(order));
    assert_eq!(level_state.last_order, Some(order));
    assert_eq!(level_state.total_remaining_quantity, TEST_ORDER_QUANTITY);
    assert_eq!(level_state.order_count, 1);
    assert_eq!(level_state.rent_payer, payer.pubkey());
    assert_eq!(level_state.bump, expected_bump);

    assert_eq!(order_state.price_level, price_level);
    assert_eq!(order_state.previous_order, None);
    assert_eq!(order_state.next_order, None);
}

#[test]
fn second_bid_level_is_rejected_without_changing_best_bid() {
    let ActiveMarketFixture {
        mut svm,
        payer,
        market,
        ..
    } = setup_active_market(9, TEST_PRICE_TICK_SIZE, TEST_QUANTITY_LOT_SIZE);
    let first_price = TEST_ORDER_PRICE;
    let second_price = TEST_ORDER_PRICE + TEST_PRICE_TICK_SIZE;

    let (_, first_result) =
        send_initial_limit_order(&mut svm, &payer, market, first_price, TEST_ORDER_QUANTITY);
    assert!(
        first_result.is_ok(),
        "first bid placement failed: {first_result:?}"
    );

    let (second_order, second_result) =
        send_initial_limit_order(&mut svm, &payer, market, second_price, TEST_ORDER_QUANTITY);

    assert!(
        second_result.is_err(),
        "second price level was accepted before sorted insertion was implemented"
    );

    let market_state = load_market(&svm, market);
    assert_eq!(market_state.best_bid, Some(first_price));
    assert_eq!(market_state.next_order_id, 2);
    assert_eq!(market_state.open_order_count, 1);
    assert!(svm.get_account(&second_order).is_none());

    let (second_level, _) = outcomia::derive_price_level_pda(
        &outcomia::id(),
        &market,
        outcomia::state::OrderSide::Bid,
        second_price,
    );
    assert!(svm.get_account(&second_level).is_none());
}

#[test]
fn second_bid_at_same_price_appends_to_fifo_queue() {
    let ActiveMarketFixture {
        mut svm,
        payer,
        market,
        ..
    } = setup_active_market(9, TEST_PRICE_TICK_SIZE, TEST_QUANTITY_LOT_SIZE);

    let (first_order, first_result) = send_initial_limit_order(
        &mut svm,
        &payer,
        market,
        TEST_ORDER_PRICE,
        TEST_ORDER_QUANTITY,
    );
    assert!(
        first_result.is_ok(),
        "first order placement failed: {first_result:?}"
    );

    let (second_order, second_result) = send_append_limit_order(
        &mut svm,
        &payer,
        market,
        outcomia::state::OrderSide::Bid,
        TEST_ORDER_PRICE,
        TEST_ORDER_QUANTITY,
        first_order,
    );
    assert!(
        second_result.is_ok(),
        "FIFO append failed: {second_result:?}"
    );

    let (price_level, _) = outcomia::derive_price_level_pda(
        &outcomia::id(),
        &market,
        outcomia::state::OrderSide::Bid,
        TEST_ORDER_PRICE,
    );
    let market_state = load_market(&svm, market);
    let level_state = load_price_level(&svm, price_level);
    let first_state = load_order(&svm, first_order);
    let second_state = load_order(&svm, second_order);

    let event = support::events::single_event::<outcomia::events::OrderPlacedEvent>(&second_result);
    assert_eq!(event.market, market);
    assert_eq!(event.order, second_order);
    assert_eq!(event.order_id, second_state.order_id);
    assert_eq!(event.owner, payer.pubkey());
    assert_eq!(event.side, outcomia::state::OrderSide::Bid);
    assert_eq!(event.price, TEST_ORDER_PRICE);
    assert_eq!(event.quantity, TEST_ORDER_QUANTITY);
    assert_eq!(event.locked_collateral, second_state.locked_collateral);
    assert_eq!(event.price_level, price_level);

    assert_eq!(market_state.best_bid, Some(TEST_ORDER_PRICE));
    assert_eq!(market_state.next_order_id, 3);
    assert_eq!(market_state.open_order_count, 2);

    assert_eq!(level_state.first_order, Some(first_order));
    assert_eq!(level_state.last_order, Some(second_order));
    assert_eq!(level_state.order_count, 2);
    assert_eq!(
        level_state.total_remaining_quantity,
        TEST_ORDER_QUANTITY * 2
    );

    assert_eq!(first_state.previous_order, None);
    assert_eq!(first_state.next_order, Some(second_order));

    assert_eq!(second_state.previous_order, Some(first_order));
    assert_eq!(second_state.next_order, None);
    assert_eq!(second_state.price_level, price_level);
}

#[test]
fn three_bids_at_same_price_preserve_fifo_order() {
    let ActiveMarketFixture {
        mut svm,
        payer,
        market,
        ..
    } = setup_active_market(9, TEST_PRICE_TICK_SIZE, TEST_QUANTITY_LOT_SIZE);

    let (first_order, first_result) = send_initial_limit_order(
        &mut svm,
        &payer,
        market,
        TEST_ORDER_PRICE,
        TEST_ORDER_QUANTITY,
    );
    assert!(
        first_result.is_ok(),
        "first order placement failed: {first_result:?}"
    );

    let (second_order, second_result) = send_append_limit_order(
        &mut svm,
        &payer,
        market,
        outcomia::state::OrderSide::Bid,
        TEST_ORDER_PRICE,
        TEST_ORDER_QUANTITY,
        first_order,
    );
    assert!(
        second_result.is_ok(),
        "second order append failed: {second_result:?}"
    );

    let (third_order, third_result) = send_append_limit_order(
        &mut svm,
        &payer,
        market,
        outcomia::state::OrderSide::Bid,
        TEST_ORDER_PRICE,
        TEST_ORDER_QUANTITY,
        second_order,
    );
    assert!(
        third_result.is_ok(),
        "third order append failed: {third_result:?}"
    );

    let (price_level, _) = outcomia::derive_price_level_pda(
        &outcomia::id(),
        &market,
        outcomia::state::OrderSide::Bid,
        TEST_ORDER_PRICE,
    );
    let market_state = load_market(&svm, market);

    let level_state = load_price_level(&svm, price_level);
    let first_state = load_order(&svm, first_order);
    let second_state = load_order(&svm, second_order);
    let third_state = load_order(&svm, third_order);

    assert_eq!(market_state.best_bid, Some(TEST_ORDER_PRICE));
    assert_eq!(market_state.best_ask, None);
    assert_eq!(market_state.next_order_id, 4);
    assert_eq!(market_state.open_order_count, 3);

    assert_eq!(level_state.first_order, Some(first_order));
    assert_eq!(level_state.last_order, Some(third_order));
    assert_eq!(level_state.order_count, 3);
    assert_eq!(
        level_state.total_remaining_quantity,
        TEST_ORDER_QUANTITY * 3
    );

    assert_eq!(first_state.previous_order, None);
    assert_eq!(first_state.next_order, Some(second_order));
    assert_eq!(second_state.previous_order, Some(first_order));
    assert_eq!(second_state.next_order, Some(third_order));
    assert_eq!(third_state.previous_order, Some(second_order));
    assert_eq!(third_state.next_order, None);

    assert_eq!(first_state.price_level, price_level);
    assert_eq!(second_state.price_level, price_level);
    assert_eq!(third_state.price_level, price_level);
}

#[test]
fn stale_tail_is_rejected_without_mutating_fifo_or_collateral() {
    let ActiveMarketFixture {
        mut svm,
        payer,
        market,
        quote_vault,
        ..
    } = setup_active_market(9, TEST_PRICE_TICK_SIZE, TEST_QUANTITY_LOT_SIZE);

    let (first_order, first_result) = send_initial_limit_order(
        &mut svm,
        &payer,
        market,
        TEST_ORDER_PRICE,
        TEST_ORDER_QUANTITY,
    );
    assert!(
        first_result.is_ok(),
        "first order placement failed: {first_result:?}"
    );

    let (second_order, second_result) = send_append_limit_order(
        &mut svm,
        &payer,
        market,
        outcomia::state::OrderSide::Bid,
        TEST_ORDER_PRICE,
        TEST_ORDER_QUANTITY,
        first_order,
    );
    assert!(
        second_result.is_ok(),
        "second order append failed: {second_result:?}"
    );

    let (price_level, _) = outcomia::derive_price_level_pda(
        &outcomia::id(),
        &market,
        outcomia::state::OrderSide::Bid,
        TEST_ORDER_PRICE,
    );
    let market_before = load_market(&svm, market);
    let level_before = load_price_level(&svm, price_level);
    let vault_balance_before = token_balance(&svm, quote_vault);

    // The current tail is `second_order`; supplying the older first order must
    // fail before any collateral or queue mutation can commit.
    let (rejected_order, rejected_result) = send_append_limit_order(
        &mut svm,
        &payer,
        market,
        outcomia::state::OrderSide::Bid,
        TEST_ORDER_PRICE,
        TEST_ORDER_QUANTITY,
        first_order,
    );
    assert!(
        rejected_result.is_err(),
        "append with a stale FIFO tail was accepted"
    );

    let market_after = load_market(&svm, market);
    let level_after = load_price_level(&svm, price_level);
    let first_after = load_order(&svm, first_order);
    let second_after = load_order(&svm, second_order);

    assert_eq!(market_after.next_order_id, market_before.next_order_id);
    assert_eq!(
        market_after.open_order_count,
        market_before.open_order_count
    );
    assert_eq!(market_after.best_bid, market_before.best_bid);
    assert_eq!(market_after.best_ask, market_before.best_ask);

    assert_eq!(level_after.first_order, level_before.first_order);
    assert_eq!(level_after.last_order, level_before.last_order);
    assert_eq!(level_after.order_count, level_before.order_count);
    assert_eq!(
        level_after.total_remaining_quantity,
        level_before.total_remaining_quantity
    );

    assert_eq!(first_after.previous_order, None);
    assert_eq!(first_after.next_order, Some(second_order));
    assert_eq!(second_after.previous_order, Some(first_order));
    assert_eq!(second_after.next_order, None);

    assert!(svm.get_account(&rejected_order).is_none());
    assert_eq!(token_balance(&svm, quote_vault), vault_balance_before);
}

#[test]
fn second_ask_at_same_price_appends_to_fifo_queue() {
    let ActiveMarketFixture {
        mut svm,
        payer,
        market,
        base_mint,
        vault_authority,
        base_vault,
        ..
    } = setup_active_market(9, TEST_PRICE_TICK_SIZE, TEST_QUANTITY_LOT_SIZE);
    let first_collateral =
        create_test_token_account(&mut svm, base_mint, payer.pubkey(), TEST_ORDER_QUANTITY);
    let (first_order, first_result) = send_initial_limit_order_with_collateral(
        &mut svm,
        &payer,
        market,
        outcomia::state::OrderSide::Ask,
        TEST_ORDER_PRICE,
        TEST_ORDER_QUANTITY,
        base_mint,
        first_collateral,
        vault_authority,
        base_vault,
    );
    assert!(
        first_result.is_ok(),
        "first ask placement failed: {first_result:?}"
    );

    let (second_order, second_result) = send_append_limit_order(
        &mut svm,
        &payer,
        market,
        outcomia::state::OrderSide::Ask,
        TEST_ORDER_PRICE,
        TEST_ORDER_QUANTITY,
        first_order,
    );
    assert!(
        second_result.is_ok(),
        "second ask append failed: {second_result:?}"
    );

    let (price_level, _) = outcomia::derive_price_level_pda(
        &outcomia::id(),
        &market,
        outcomia::state::OrderSide::Ask,
        TEST_ORDER_PRICE,
    );
    let market_state = load_market(&svm, market);
    let level_state = load_price_level(&svm, price_level);
    let first_state = load_order(&svm, first_order);
    let second_state = load_order(&svm, second_order);

    assert_eq!(market_state.best_bid, None);
    assert_eq!(market_state.best_ask, Some(TEST_ORDER_PRICE));
    assert_eq!(market_state.next_order_id, 3);
    assert_eq!(market_state.open_order_count, 2);
    assert_eq!(level_state.first_order, Some(first_order));
    assert_eq!(level_state.last_order, Some(second_order));
    assert_eq!(level_state.order_count, 2);
    assert_eq!(
        level_state.total_remaining_quantity,
        TEST_ORDER_QUANTITY * 2
    );
    assert_eq!(first_state.previous_order, None);
    assert_eq!(first_state.next_order, Some(second_order));
    assert_eq!(second_state.previous_order, Some(first_order));
    assert_eq!(second_state.next_order, None);
    assert_eq!(token_balance(&svm, base_vault), 0);
    assert_eq!(
        load_trader_balance(&svm, market, payer.pubkey()).base_locked,
        TEST_ORDER_QUANTITY * 2
    );
}

#[test]
fn append_is_rejected_while_market_is_paused_without_mutation() {
    let ActiveMarketFixture {
        mut svm,
        payer,
        market,
        quote_vault,
        ..
    } = setup_active_market(9, TEST_PRICE_TICK_SIZE, TEST_QUANTITY_LOT_SIZE);
    let (first_order, first_result) = send_initial_limit_order(
        &mut svm,
        &payer,
        market,
        TEST_ORDER_PRICE,
        TEST_ORDER_QUANTITY,
    );
    assert!(
        first_result.is_ok(),
        "first bid placement failed: {first_result:?}"
    );
    assert!(
        send_pause_market(&mut svm, &payer, market).is_ok(),
        "market pause failed"
    );

    let (price_level, _) = outcomia::derive_price_level_pda(
        &outcomia::id(),
        &market,
        outcomia::state::OrderSide::Bid,
        TEST_ORDER_PRICE,
    );
    let level_before = load_price_level(&svm, price_level);
    let vault_balance_before = token_balance(&svm, quote_vault);

    let (rejected_order, rejected_result) = send_append_limit_order(
        &mut svm,
        &payer,
        market,
        outcomia::state::OrderSide::Bid,
        TEST_ORDER_PRICE,
        TEST_ORDER_QUANTITY,
        first_order,
    );
    assert!(
        rejected_result.is_err(),
        "append was accepted while the market was paused"
    );

    let market_after = load_market(&svm, market);
    let level_after = load_price_level(&svm, price_level);
    let first_after = load_order(&svm, first_order);
    assert_eq!(market_after.status, outcomia::state::MarketStatus::Paused);
    assert_eq!(market_after.next_order_id, 2);
    assert_eq!(market_after.open_order_count, 1);
    assert_eq!(level_after.first_order, level_before.first_order);
    assert_eq!(level_after.last_order, level_before.last_order);
    assert_eq!(level_after.order_count, level_before.order_count);
    assert_eq!(
        level_after.total_remaining_quantity,
        level_before.total_remaining_quantity
    );
    assert_eq!(first_after.previous_order, None);
    assert_eq!(first_after.next_order, None);
    assert!(svm.get_account(&rejected_order).is_none());
    assert_eq!(token_balance(&svm, quote_vault), vault_balance_before);
}

#[test]
fn insufficient_append_collateral_rolls_back_fifo_and_counters() {
    let ActiveMarketFixture {
        mut svm,
        payer,
        market,
        quote_mint,
        vault_authority,
        quote_vault,
        ..
    } = setup_active_market(9, TEST_PRICE_TICK_SIZE, TEST_QUANTITY_LOT_SIZE);
    let (first_order, first_result) = send_initial_limit_order(
        &mut svm,
        &payer,
        market,
        TEST_ORDER_PRICE,
        TEST_ORDER_QUANTITY,
    );
    assert!(
        first_result.is_ok(),
        "first bid placement failed: {first_result:?}"
    );

    let (price_level, _) = outcomia::derive_price_level_pda(
        &outcomia::id(),
        &market,
        outcomia::state::OrderSide::Bid,
        TEST_ORDER_PRICE,
    );
    let insufficient_amount = 499_999;
    let trader_collateral =
        create_test_token_account(&mut svm, quote_mint, payer.pubkey(), insufficient_amount);
    let balance_address =
        outcomia::derive_trader_balance_pda(&outcomia::id(), &market, &payer.pubkey()).0;
    let mut balance = load_trader_balance(&svm, market, payer.pubkey());
    balance.quote_free = insufficient_amount;
    store_trader_balance(&mut svm, balance_address, &balance);
    let level_before = load_price_level(&svm, price_level);
    let vault_balance_before = token_balance(&svm, quote_vault);

    let (rejected_order, rejected_result) = send_append_limit_order_with_accounts(
        &mut svm,
        &payer,
        market,
        outcomia::state::OrderSide::Bid,
        TEST_ORDER_PRICE,
        TEST_ORDER_QUANTITY,
        first_order,
        price_level,
        quote_mint,
        trader_collateral,
        vault_authority,
        quote_vault,
    );
    assert!(
        rejected_result.is_err(),
        "append with insufficient collateral was accepted"
    );

    let market_after = load_market(&svm, market);
    let level_after = load_price_level(&svm, price_level);
    let first_after = load_order(&svm, first_order);
    assert_eq!(market_after.next_order_id, 2);
    assert_eq!(market_after.open_order_count, 1);
    assert_eq!(level_after.first_order, level_before.first_order);
    assert_eq!(level_after.last_order, level_before.last_order);
    assert_eq!(level_after.order_count, level_before.order_count);
    assert_eq!(
        level_after.total_remaining_quantity,
        level_before.total_remaining_quantity
    );
    assert_eq!(first_after.previous_order, None);
    assert_eq!(first_after.next_order, None);
    assert!(svm.get_account(&rejected_order).is_none());
    assert_eq!(token_balance(&svm, trader_collateral), insufficient_amount);
    assert_eq!(token_balance(&svm, quote_vault), vault_balance_before);
}

#[test]
fn opposite_side_price_level_is_rejected_without_mutation() {
    let ActiveMarketFixture {
        mut svm,
        payer,
        market,
        base_mint,
        quote_mint,
        vault_authority,
        base_vault,
        quote_vault,
    } = setup_active_market(9, TEST_PRICE_TICK_SIZE, TEST_QUANTITY_LOT_SIZE);
    let (bid_order, bid_result) = send_initial_limit_order(
        &mut svm,
        &payer,
        market,
        TEST_ORDER_PRICE,
        TEST_ORDER_QUANTITY,
    );
    assert!(bid_result.is_ok(), "bid placement failed: {bid_result:?}");

    let ask_collateral =
        create_test_token_account(&mut svm, base_mint, payer.pubkey(), TEST_ORDER_QUANTITY);
    let (_, ask_result) = send_initial_limit_order_with_collateral(
        &mut svm,
        &payer,
        market,
        outcomia::state::OrderSide::Ask,
        TEST_ORDER_PRICE,
        TEST_ORDER_QUANTITY,
        base_mint,
        ask_collateral,
        vault_authority,
        base_vault,
    );
    assert!(ask_result.is_ok(), "ask placement failed: {ask_result:?}");

    let (bid_level, _) = outcomia::derive_price_level_pda(
        &outcomia::id(),
        &market,
        outcomia::state::OrderSide::Bid,
        TEST_ORDER_PRICE,
    );
    let (ask_level, _) = outcomia::derive_price_level_pda(
        &outcomia::id(),
        &market,
        outcomia::state::OrderSide::Ask,
        TEST_ORDER_PRICE,
    );
    let trader_collateral =
        create_test_token_account(&mut svm, quote_mint, payer.pubkey(), u64::MAX);
    let bid_level_before = load_price_level(&svm, bid_level);
    let ask_level_before = load_price_level(&svm, ask_level);
    let vault_balance_before = token_balance(&svm, quote_vault);

    let (rejected_order, rejected_result) = send_append_limit_order_with_accounts(
        &mut svm,
        &payer,
        market,
        outcomia::state::OrderSide::Bid,
        TEST_ORDER_PRICE,
        TEST_ORDER_QUANTITY,
        bid_order,
        ask_level,
        quote_mint,
        trader_collateral,
        vault_authority,
        quote_vault,
    );
    assert!(
        rejected_result.is_err(),
        "opposite-side price level was accepted"
    );

    let market_after = load_market(&svm, market);
    let bid_level_after = load_price_level(&svm, bid_level);
    let ask_level_after = load_price_level(&svm, ask_level);
    let bid_after = load_order(&svm, bid_order);
    assert_eq!(market_after.next_order_id, 3);
    assert_eq!(market_after.open_order_count, 2);
    assert_eq!(bid_level_after.first_order, bid_level_before.first_order);
    assert_eq!(bid_level_after.last_order, bid_level_before.last_order);
    assert_eq!(bid_level_after.order_count, bid_level_before.order_count);
    assert_eq!(ask_level_after.first_order, ask_level_before.first_order);
    assert_eq!(ask_level_after.last_order, ask_level_before.last_order);
    assert_eq!(ask_level_after.order_count, ask_level_before.order_count);
    assert_eq!(bid_after.previous_order, None);
    assert_eq!(bid_after.next_order, None);
    assert!(svm.get_account(&rejected_order).is_none());
    assert_eq!(token_balance(&svm, quote_vault), vault_balance_before);
}

#[test]
fn better_bid_becomes_new_best_and_links_previous_best_as_worse() {
    let ActiveMarketFixture {
        mut svm,
        payer,
        market,
        quote_vault,
        ..
    } = setup_active_market(9, TEST_PRICE_TICK_SIZE, TEST_QUANTITY_LOT_SIZE);
    let original_price = TEST_ORDER_PRICE;
    let better_price = TEST_ORDER_PRICE + TEST_PRICE_TICK_SIZE;

    let (original_order, original_result) = send_initial_limit_order(
        &mut svm,
        &payer,
        market,
        original_price,
        TEST_ORDER_QUANTITY,
    );
    assert!(
        original_result.is_ok(),
        "original bid placement failed: {original_result:?}"
    );
    let (original_level, _) = outcomia::derive_price_level_pda(
        &outcomia::id(),
        &market,
        outcomia::state::OrderSide::Bid,
        original_price,
    );

    let (new_order, insert_result) = send_insert_limit_order(
        &mut svm,
        &payer,
        market,
        outcomia::state::OrderSide::Bid,
        better_price,
        TEST_ORDER_QUANTITY,
        None,
        Some(original_level),
    );
    assert!(
        insert_result.is_ok(),
        "better bid insertion failed: {insert_result:?}"
    );

    let (new_level, expected_bump) = outcomia::derive_price_level_pda(
        &outcomia::id(),
        &market,
        outcomia::state::OrderSide::Bid,
        better_price,
    );
    let market_state = load_market(&svm, market);
    let new_level_state = load_price_level(&svm, new_level);
    let original_level_state = load_price_level(&svm, original_level);
    let original_order_state = load_order(&svm, original_order);
    let new_order_state = load_order(&svm, new_order);

    assert_eq!(market_state.best_bid, Some(better_price));
    assert_eq!(market_state.best_ask, None);
    assert_eq!(market_state.next_order_id, 3);
    assert_eq!(market_state.open_order_count, 2);

    assert_eq!(new_level_state.market, market);
    assert_eq!(new_level_state.side, outcomia::state::OrderSide::Bid);
    assert_eq!(new_level_state.price, better_price);
    assert_eq!(new_level_state.better_price, None);
    assert_eq!(new_level_state.worse_price, Some(original_price));
    assert_eq!(new_level_state.first_order, Some(new_order));
    assert_eq!(new_level_state.last_order, Some(new_order));
    assert_eq!(
        new_level_state.total_remaining_quantity,
        TEST_ORDER_QUANTITY
    );
    assert_eq!(new_level_state.order_count, 1);
    assert_eq!(new_level_state.rent_payer, payer.pubkey());
    assert_eq!(new_level_state.bump, expected_bump);

    assert_eq!(original_level_state.better_price, Some(better_price));
    assert_eq!(original_level_state.worse_price, None);
    assert_eq!(original_level_state.first_order, Some(original_order));
    assert_eq!(original_level_state.last_order, Some(original_order));
    assert_eq!(original_level_state.order_count, 1);

    assert_eq!(original_order_state.price_level, original_level);
    assert_eq!(original_order_state.previous_order, None);
    assert_eq!(original_order_state.next_order, None);
    assert_eq!(new_order_state.price_level, new_level);
    assert_eq!(new_order_state.previous_order, None);
    assert_eq!(new_order_state.next_order, None);
    assert_eq!(token_balance(&svm, quote_vault), 0);
    assert_eq!(
        load_trader_balance(&svm, market, payer.pubkey()).quote_locked,
        original_order_state.locked_collateral + new_order_state.locked_collateral
    );
}

#[test]
fn better_ask_becomes_new_best_and_links_previous_best_as_worse() {
    let ActiveMarketFixture {
        mut svm,
        payer,
        market,
        base_mint,
        vault_authority,
        base_vault,
        ..
    } = setup_active_market(9, TEST_PRICE_TICK_SIZE, TEST_QUANTITY_LOT_SIZE);
    let original_price = TEST_ORDER_PRICE;
    let better_price = TEST_ORDER_PRICE - TEST_PRICE_TICK_SIZE;
    let trader_base =
        create_test_token_account(&mut svm, base_mint, payer.pubkey(), TEST_ORDER_QUANTITY);

    let (_, original_result) = send_initial_limit_order_with_collateral(
        &mut svm,
        &payer,
        market,
        outcomia::state::OrderSide::Ask,
        original_price,
        TEST_ORDER_QUANTITY,
        base_mint,
        trader_base,
        vault_authority,
        base_vault,
    );
    assert!(
        original_result.is_ok(),
        "original ask placement failed: {original_result:?}"
    );
    let (original_level, _) = outcomia::derive_price_level_pda(
        &outcomia::id(),
        &market,
        outcomia::state::OrderSide::Ask,
        original_price,
    );

    let (new_order, insert_result) = send_insert_limit_order(
        &mut svm,
        &payer,
        market,
        outcomia::state::OrderSide::Ask,
        better_price,
        TEST_ORDER_QUANTITY,
        None,
        Some(original_level),
    );
    assert!(
        insert_result.is_ok(),
        "better ask insertion failed: {insert_result:?}"
    );

    let (new_level, _) = outcomia::derive_price_level_pda(
        &outcomia::id(),
        &market,
        outcomia::state::OrderSide::Ask,
        better_price,
    );
    let market_state = load_market(&svm, market);
    let new_level_state = load_price_level(&svm, new_level);
    let original_level_state = load_price_level(&svm, original_level);
    let new_order_state = load_order(&svm, new_order);

    assert_eq!(market_state.best_bid, None);
    assert_eq!(market_state.best_ask, Some(better_price));
    assert_eq!(market_state.next_order_id, 3);
    assert_eq!(market_state.open_order_count, 2);
    assert_eq!(new_level_state.better_price, None);
    assert_eq!(new_level_state.worse_price, Some(original_price));
    assert_eq!(new_level_state.first_order, Some(new_order));
    assert_eq!(new_level_state.last_order, Some(new_order));
    assert_eq!(original_level_state.better_price, Some(better_price));
    assert_eq!(original_level_state.worse_price, None);
    assert_eq!(new_order_state.price_level, new_level);
    assert_eq!(new_order_state.locked_collateral, TEST_ORDER_QUANTITY);
    assert_eq!(token_balance(&svm, base_vault), 0);
    assert_eq!(
        load_trader_balance(&svm, market, payer.pubkey()).base_locked,
        TEST_ORDER_QUANTITY * 2
    );
}

#[test]
fn empty_side_rejects_an_unexpected_neighbor_without_mutation() {
    let ActiveMarketFixture {
        mut svm,
        payer,
        market,
        ..
    } = setup_active_market(9, TEST_PRICE_TICK_SIZE, TEST_QUANTITY_LOT_SIZE);

    let (_, bid_result) = send_initial_limit_order(
        &mut svm,
        &payer,
        market,
        TEST_ORDER_PRICE,
        TEST_ORDER_QUANTITY,
    );
    assert!(bid_result.is_ok(), "bid placement failed: {bid_result:?}");
    let (bid_level, _) = outcomia::derive_price_level_pda(
        &outcomia::id(),
        &market,
        outcomia::state::OrderSide::Bid,
        TEST_ORDER_PRICE,
    );
    let rejected_ask_price = TEST_ORDER_PRICE - TEST_PRICE_TICK_SIZE;

    let (rejected_order, result) = send_insert_limit_order(
        &mut svm,
        &payer,
        market,
        outcomia::state::OrderSide::Ask,
        rejected_ask_price,
        TEST_ORDER_QUANTITY,
        None,
        Some(bid_level),
    );

    assert!(result.is_err(), "empty ask side accepted a worse neighbor");
    let market_state = load_market(&svm, market);
    assert_eq!(market_state.best_bid, Some(TEST_ORDER_PRICE));
    assert_eq!(market_state.best_ask, None);
    assert_eq!(market_state.next_order_id, 2);
    assert_eq!(market_state.open_order_count, 1);
    assert!(svm.get_account(&rejected_order).is_none());
}

#[test]
fn bid_levels_support_middle_and_new_worst_insertion() {
    let ActiveMarketFixture {
        mut svm,
        payer,
        market,
        ..
    } = setup_active_market(9, TEST_PRICE_TICK_SIZE, TEST_QUANTITY_LOT_SIZE);
    let side = outcomia::state::OrderSide::Bid;
    let first_price = TEST_ORDER_PRICE;
    let best_price = first_price + 3 * TEST_PRICE_TICK_SIZE;
    let middle_price = first_price + 2 * TEST_PRICE_TICK_SIZE;
    let worst_price = first_price - TEST_PRICE_TICK_SIZE;

    let (_, first_level) =
        insert_level_successfully(&mut svm, &payer, market, side, first_price, None, None);
    let (_, best_level) = insert_level_successfully(
        &mut svm,
        &payer,
        market,
        side,
        best_price,
        None,
        Some(first_level),
    );
    let (middle_order, middle_level) = insert_level_successfully(
        &mut svm,
        &payer,
        market,
        side,
        middle_price,
        Some(best_level),
        Some(first_level),
    );
    let (worst_order, worst_level) = insert_level_successfully(
        &mut svm,
        &payer,
        market,
        side,
        worst_price,
        Some(first_level),
        None,
    );

    let market_state = load_market(&svm, market);
    let best = load_price_level(&svm, best_level);
    let middle = load_price_level(&svm, middle_level);
    let first = load_price_level(&svm, first_level);
    let worst = load_price_level(&svm, worst_level);

    assert_eq!(market_state.best_bid, Some(best_price));
    assert_eq!(market_state.next_order_id, 5);
    assert_eq!(market_state.open_order_count, 4);
    assert_eq!(best.better_price, None);
    assert_eq!(best.worse_price, Some(middle_price));
    assert_eq!(middle.better_price, Some(best_price));
    assert_eq!(middle.worse_price, Some(first_price));
    assert_eq!(first.better_price, Some(middle_price));
    assert_eq!(first.worse_price, Some(worst_price));
    assert_eq!(worst.better_price, Some(first_price));
    assert_eq!(worst.worse_price, None);
    assert_eq!(load_order(&svm, middle_order).price_level, middle_level);
    assert_eq!(load_order(&svm, worst_order).price_level, worst_level);
}

#[test]
fn ask_levels_support_middle_and_new_worst_insertion() {
    let ActiveMarketFixture {
        mut svm,
        payer,
        market,
        ..
    } = setup_active_market(9, TEST_PRICE_TICK_SIZE, TEST_QUANTITY_LOT_SIZE);
    let side = outcomia::state::OrderSide::Ask;
    let first_price = TEST_ORDER_PRICE;
    let best_price = first_price - 3 * TEST_PRICE_TICK_SIZE;
    let middle_price = first_price - 2 * TEST_PRICE_TICK_SIZE;
    let worst_price = first_price + TEST_PRICE_TICK_SIZE;

    let (_, first_level) =
        insert_level_successfully(&mut svm, &payer, market, side, first_price, None, None);
    let (_, best_level) = insert_level_successfully(
        &mut svm,
        &payer,
        market,
        side,
        best_price,
        None,
        Some(first_level),
    );
    let (middle_order, middle_level) = insert_level_successfully(
        &mut svm,
        &payer,
        market,
        side,
        middle_price,
        Some(best_level),
        Some(first_level),
    );
    let (worst_order, worst_level) = insert_level_successfully(
        &mut svm,
        &payer,
        market,
        side,
        worst_price,
        Some(first_level),
        None,
    );

    let market_state = load_market(&svm, market);
    let best = load_price_level(&svm, best_level);
    let middle = load_price_level(&svm, middle_level);
    let first = load_price_level(&svm, first_level);
    let worst = load_price_level(&svm, worst_level);

    assert_eq!(market_state.best_ask, Some(best_price));
    assert_eq!(market_state.next_order_id, 5);
    assert_eq!(market_state.open_order_count, 4);
    assert_eq!(best.better_price, None);
    assert_eq!(best.worse_price, Some(middle_price));
    assert_eq!(middle.better_price, Some(best_price));
    assert_eq!(middle.worse_price, Some(first_price));
    assert_eq!(first.better_price, Some(middle_price));
    assert_eq!(first.worse_price, Some(worst_price));
    assert_eq!(worst.better_price, Some(first_price));
    assert_eq!(worst.worse_price, None);
    assert_eq!(load_order(&svm, middle_order).price_level, middle_level);
    assert_eq!(load_order(&svm, worst_order).price_level, worst_level);
}

#[test]
fn invalid_middle_and_worst_neighbors_roll_back_atomically() {
    let ActiveMarketFixture {
        mut svm,
        payer,
        market,
        quote_vault,
        ..
    } = setup_active_market(9, TEST_PRICE_TICK_SIZE, TEST_QUANTITY_LOT_SIZE);
    let side = outcomia::state::OrderSide::Bid;
    let first_price = TEST_ORDER_PRICE;
    let best_price = first_price + 3 * TEST_PRICE_TICK_SIZE;
    let worst_price = first_price - TEST_PRICE_TICK_SIZE;

    let (_, first_level) =
        insert_level_successfully(&mut svm, &payer, market, side, first_price, None, None);
    let (_, best_level) = insert_level_successfully(
        &mut svm,
        &payer,
        market,
        side,
        best_price,
        None,
        Some(first_level),
    );
    let (_, worst_level) = insert_level_successfully(
        &mut svm,
        &payer,
        market,
        side,
        worst_price,
        Some(first_level),
        None,
    );

    let vault_before = token_balance(&svm, quote_vault);

    // These levels are canonical but not adjacent because `first_level` sits
    // between them. The reciprocal-link check must reject the skipped node.
    let skipped_price = first_price + 2 * TEST_PRICE_TICK_SIZE;
    let (skipped_order, skipped_result) = send_insert_limit_order(
        &mut svm,
        &payer,
        market,
        side,
        skipped_price,
        TEST_ORDER_QUANTITY,
        Some(best_level),
        Some(worst_level),
    );
    assert!(
        skipped_result.is_err(),
        "nonadjacent neighbors were accepted"
    );

    // The supplied levels are adjacent, but the proposed price is outside
    // their strict interval and therefore cannot be placed between them.
    let unordered_price = first_price - 2 * TEST_PRICE_TICK_SIZE;
    let (unordered_order, unordered_result) = send_insert_limit_order(
        &mut svm,
        &payer,
        market,
        side,
        unordered_price,
        TEST_ORDER_QUANTITY,
        Some(best_level),
        Some(first_level),
    );
    assert!(
        unordered_result.is_err(),
        "out-of-range middle price was accepted"
    );

    // A new-worst insertion must extend the actual terminal node, not merely
    // any canonical level with a lower-priority proposed price.
    let false_worst_price = first_price - 3 * TEST_PRICE_TICK_SIZE;
    let (false_worst_order, false_worst_result) = send_insert_limit_order(
        &mut svm,
        &payer,
        market,
        side,
        false_worst_price,
        TEST_ORDER_QUANTITY,
        Some(first_level),
        None,
    );
    assert!(
        false_worst_result.is_err(),
        "nonterminal level was accepted as the worst boundary"
    );

    let market_state = load_market(&svm, market);
    let best = load_price_level(&svm, best_level);
    let first = load_price_level(&svm, first_level);
    let worst = load_price_level(&svm, worst_level);
    assert_eq!(market_state.best_bid, Some(best_price));
    assert_eq!(market_state.next_order_id, 4);
    assert_eq!(market_state.open_order_count, 3);
    assert_eq!(best.worse_price, Some(first_price));
    assert_eq!(first.better_price, Some(best_price));
    assert_eq!(first.worse_price, Some(worst_price));
    assert_eq!(worst.better_price, Some(first_price));
    assert_eq!(worst.worse_price, None);
    assert_eq!(token_balance(&svm, quote_vault), vault_before);
    assert!(svm.get_account(&skipped_order).is_none());
    assert!(svm.get_account(&unordered_order).is_none());
    assert!(svm.get_account(&false_worst_order).is_none());
}

#[test]
fn insert_rejects_neighbors_from_wrong_side_and_market() {
    let ActiveMarketFixture {
        mut svm,
        payer,
        market,
        quote_vault,
        ..
    } = setup_active_market(9, TEST_PRICE_TICK_SIZE, TEST_QUANTITY_LOT_SIZE);
    let bid = outcomia::state::OrderSide::Bid;
    let ask = outcomia::state::OrderSide::Ask;

    let (_, bid_level) =
        insert_level_successfully(&mut svm, &payer, market, bid, TEST_ORDER_PRICE, None, None);
    let (_, ask_level) =
        insert_level_successfully(&mut svm, &payer, market, ask, TEST_ORDER_PRICE, None, None);
    let vault_before = token_balance(&svm, quote_vault);

    let wrong_side_price = TEST_ORDER_PRICE - TEST_PRICE_TICK_SIZE;
    let (wrong_side_order, wrong_side_result) = send_insert_limit_order(
        &mut svm,
        &payer,
        market,
        bid,
        wrong_side_price,
        TEST_ORDER_QUANTITY,
        Some(ask_level),
        None,
    );
    assert!(
        wrong_side_result.is_err(),
        "ask level was accepted on bid side"
    );

    // Create a second valid market and level. Valid ownership and serialization
    // are not enough: a neighbor is scoped to exactly one market-side list.
    let other_base = create_test_mint(&mut svm, 9);
    let other_quote = create_test_mint(&mut svm, 6);
    let (other_market, initialize_result) =
        send_initialize_market(&mut svm, &payer, other_base, other_quote);
    assert!(initialize_result.is_ok(), "second market setup failed");
    let (_, other_level) = insert_level_successfully(
        &mut svm,
        &payer,
        other_market,
        bid,
        TEST_ORDER_PRICE,
        None,
        None,
    );

    let wrong_market_price = TEST_ORDER_PRICE - 2 * TEST_PRICE_TICK_SIZE;
    let (wrong_market_order, wrong_market_result) = send_insert_limit_order(
        &mut svm,
        &payer,
        market,
        bid,
        wrong_market_price,
        TEST_ORDER_QUANTITY,
        Some(other_level),
        None,
    );
    assert!(
        wrong_market_result.is_err(),
        "level from another market was accepted"
    );

    let market_state = load_market(&svm, market);
    let bid_state = load_price_level(&svm, bid_level);
    assert_eq!(market_state.best_bid, Some(TEST_ORDER_PRICE));
    assert_eq!(market_state.best_ask, Some(TEST_ORDER_PRICE));
    assert_eq!(market_state.next_order_id, 3);
    assert_eq!(market_state.open_order_count, 2);
    assert_eq!(bid_state.better_price, None);
    assert_eq!(bid_state.worse_price, None);
    assert_eq!(token_balance(&svm, quote_vault), vault_before);
    assert!(svm.get_account(&wrong_side_order).is_none());
    assert!(svm.get_account(&wrong_market_order).is_none());
}

#[test]
fn insert_rejects_noncanonical_neighbor_atomically() {
    let ActiveMarketFixture {
        mut svm,
        payer,
        market,
        quote_vault,
        ..
    } = setup_active_market(9, TEST_PRICE_TICK_SIZE, TEST_QUANTITY_LOT_SIZE);
    let side = outcomia::state::OrderSide::Bid;
    let (_, best_level) =
        insert_level_successfully(&mut svm, &payer, market, side, TEST_ORDER_PRICE, None, None);
    let vault_before = token_balance(&svm, quote_vault);

    // The data looks like a terminal level owned by Outcomia, but its address
    // is not derived from (market, side, price). The handler must not trust it.
    let fake_level = Pubkey::new_unique();
    let fake_price = TEST_ORDER_PRICE - TEST_PRICE_TICK_SIZE;
    store_price_level_at(
        &mut svm,
        fake_level,
        outcomia::state::PriceLevel {
            market,
            side,
            price: fake_price,
            better_price: Some(TEST_ORDER_PRICE),
            worse_price: None,
            first_order: None,
            last_order: None,
            total_remaining_quantity: 0,
            order_count: 0,
            rent_payer: payer.pubkey(),
            bump: 0,
        },
    );

    let rejected_price = fake_price - TEST_PRICE_TICK_SIZE;
    let (rejected_order, result) = send_insert_limit_order(
        &mut svm,
        &payer,
        market,
        side,
        rejected_price,
        TEST_ORDER_QUANTITY,
        Some(fake_level),
        None,
    );
    assert!(result.is_err(), "noncanonical neighbor was accepted");

    let market_state = load_market(&svm, market);
    let best = load_price_level(&svm, best_level);
    assert_eq!(market_state.best_bid, Some(TEST_ORDER_PRICE));
    assert_eq!(market_state.next_order_id, 2);
    assert_eq!(market_state.open_order_count, 1);
    assert_eq!(best.better_price, None);
    assert_eq!(best.worse_price, None);
    assert_eq!(token_balance(&svm, quote_vault), vault_before);
    assert!(svm.get_account(&rejected_order).is_none());
}

#[test]
fn edge_insertions_reject_wrong_priority_and_stale_best_atomically() {
    let ActiveMarketFixture {
        mut svm,
        payer,
        market,
        quote_vault,
        ..
    } = setup_active_market(9, TEST_PRICE_TICK_SIZE, TEST_QUANTITY_LOT_SIZE);
    let side = outcomia::state::OrderSide::Bid;
    let first_price = TEST_ORDER_PRICE;
    let best_price = first_price + 2 * TEST_PRICE_TICK_SIZE;

    let (_, first_level) =
        insert_level_successfully(&mut svm, &payer, market, side, first_price, None, None);
    let (_, best_level) = insert_level_successfully(
        &mut svm,
        &payer,
        market,
        side,
        best_price,
        None,
        Some(first_level),
    );
    let vault_before = token_balance(&svm, quote_vault);

    // The original level is the terminal node, but a numerically higher bid
    // cannot be appended as the new worst; it belongs between the two levels.
    let middle_price = first_price + TEST_PRICE_TICK_SIZE;
    let (rejected_order, wrong_worst_result) = send_insert_limit_order(
        &mut svm,
        &payer,
        market,
        side,
        middle_price,
        TEST_ORDER_QUANTITY,
        Some(first_level),
        None,
    );
    assert!(
        wrong_worst_result.is_err(),
        "higher-priority bid was accepted as the new worst"
    );

    // Supplying the actual best as the worse neighbor still does not make a
    // lower-priority price a valid new head.
    let (_, wrong_best_result) = send_insert_limit_order(
        &mut svm,
        &payer,
        market,
        side,
        middle_price,
        TEST_ORDER_QUANTITY,
        None,
        Some(best_level),
    );
    assert!(
        wrong_best_result.is_err(),
        "lower-priority bid was accepted as the new best"
    );

    // A genuine better price must still name the current head, not an older
    // canonical level left elsewhere in the same list.
    let better_price = best_price + TEST_PRICE_TICK_SIZE;
    let (_, stale_best_result) = send_insert_limit_order(
        &mut svm,
        &payer,
        market,
        side,
        better_price,
        TEST_ORDER_QUANTITY,
        None,
        Some(first_level),
    );
    assert!(
        stale_best_result.is_err(),
        "stale level was accepted as the current best"
    );

    let market_state = load_market(&svm, market);
    let best = load_price_level(&svm, best_level);
    let first = load_price_level(&svm, first_level);
    assert_eq!(market_state.best_bid, Some(best_price));
    assert_eq!(market_state.next_order_id, 3);
    assert_eq!(market_state.open_order_count, 2);
    assert_eq!(best.better_price, None);
    assert_eq!(best.worse_price, Some(first_price));
    assert_eq!(first.better_price, Some(best_price));
    assert_eq!(first.worse_price, None);
    assert_eq!(token_balance(&svm, quote_vault), vault_before);
    assert!(svm.get_account(&rejected_order).is_none());
}

#[test]
fn bid_taker_settles_against_partial_maker_ask() {
    let MatchFixture {
        mut svm,
        taker,
        market,
        maker_order,
        price_level,
        ..
    } = setup_partial_match(outcomia::state::OrderSide::Ask);

    let result = send_match_limit_order(
        &mut svm,
        &taker,
        market,
        maker_order,
        outcomia::state::OrderSide::Bid,
        30_000_000,
        MATCH_TAKER_QUANTITY,
    );
    assert!(result.is_ok(), "bid settlement failed: {result:?}");

    let maker = load_order(&svm, maker_order);
    let level = load_price_level(&svm, price_level);
    let maker_balance = load_trader_balance(&svm, market, maker.owner);
    let taker_balance = load_trader_balance(&svm, market, taker.pubkey());
    let market_state = load_market(&svm, market);

    let event = support::events::single_event::<outcomia::events::FillEvent>(&result);
    assert_eq!(event.market, market);
    assert_eq!(event.maker_order, maker_order);
    assert_eq!(event.maker_order_id, maker.order_id);
    assert_eq!(event.maker, maker.owner);
    assert_eq!(event.taker, taker.pubkey());
    assert_eq!(event.maker_side, outcomia::state::OrderSide::Ask);
    assert_eq!(event.execution_price, MATCH_PRICE);
    assert_eq!(event.base_quantity, MATCH_TAKER_QUANTITY);
    assert_eq!(event.quote_quantity, 50_000_000);
    assert_eq!(event.taker_fee_quote, 0);
    assert_eq!(event.maker_remaining_quantity, 3_000_000);
    assert_eq!(event.taker_remaining_quantity, 0);

    assert_eq!(maker.remaining_quantity, 3_000_000);
    assert_eq!(maker.locked_collateral, 3_000_000);
    assert_eq!(maker.status, outcomia::state::OrderStatus::Open);
    assert_eq!(level.total_remaining_quantity, 3_000_000);
    assert_eq!(level.order_count, 1);
    assert_eq!(level.first_order, Some(maker_order));
    assert_eq!(level.last_order, Some(maker_order));
    assert_eq!(maker_balance.base_locked, 3_000_000);
    assert_eq!(maker_balance.quote_free, 50_000_000);
    assert_eq!(taker_balance.quote_free, 50_000_000);
    assert_eq!(taker_balance.base_free, 2_000_000);
    assert_eq!(market_state.best_ask, Some(MATCH_PRICE));
    assert_eq!(market_state.open_order_count, 1);
    assert_market_asset_conservation(&svm, market, &[maker.owner, taker.pubkey()]);
}

#[test]
fn ask_taker_settles_against_partial_maker_bid() {
    let MatchFixture {
        mut svm,
        taker,
        market,
        maker_order,
        price_level,
        ..
    } = setup_partial_match(outcomia::state::OrderSide::Bid);

    let result = send_match_limit_order(
        &mut svm,
        &taker,
        market,
        maker_order,
        outcomia::state::OrderSide::Ask,
        20_000_000,
        MATCH_TAKER_QUANTITY,
    );
    assert!(result.is_ok(), "ask settlement failed: {result:?}");

    let maker = load_order(&svm, maker_order);
    let level = load_price_level(&svm, price_level);
    let maker_balance = load_trader_balance(&svm, market, maker.owner);
    let taker_balance = load_trader_balance(&svm, market, taker.pubkey());
    let market_state = load_market(&svm, market);

    assert_eq!(maker.remaining_quantity, 3_000_000);
    assert_eq!(maker.locked_collateral, 75_000_000);
    assert_eq!(maker.status, outcomia::state::OrderStatus::Open);
    assert_eq!(level.total_remaining_quantity, 3_000_000);
    assert_eq!(maker_balance.quote_locked, 75_000_000);
    assert_eq!(maker_balance.base_free, 2_000_000);
    assert_eq!(taker_balance.base_free, 8_000_000);
    assert_eq!(taker_balance.quote_free, 50_000_000);
    assert_eq!(market_state.best_bid, Some(MATCH_PRICE));
    assert_eq!(market_state.open_order_count, 1);
    assert_market_asset_conservation(&svm, market, &[maker.owner, taker.pubkey()]);
}

#[test]
fn non_crossing_match_is_rejected_without_mutation() {
    let MatchFixture {
        mut svm,
        taker,
        market,
        maker_order,
        price_level,
        maker_balance,
        taker_balance,
        ..
    } = setup_partial_match(outcomia::state::OrderSide::Ask);
    let tracked = [
        market,
        maker_order,
        price_level,
        maker_balance,
        taker_balance,
    ];
    let before = account_data_snapshot(&svm, &tracked);

    let result = send_match_limit_order(
        &mut svm,
        &taker,
        market,
        maker_order,
        outcomia::state::OrderSide::Bid,
        24_000_000,
        MATCH_TAKER_QUANTITY,
    );

    assert!(result.is_err());
    assert_eq!(account_data_snapshot(&svm, &tracked), before);
}

#[test]
fn insufficient_taker_free_balance_rolls_back_settlement() {
    let MatchFixture {
        mut svm,
        taker,
        market,
        maker_order,
        price_level,
        maker_balance,
        taker_balance,
        ..
    } = setup_partial_match(outcomia::state::OrderSide::Ask);
    let mut taker_state = load_trader_balance(&svm, market, taker.pubkey());
    taker_state.quote_free = 49_999_999;
    store_trader_balance(&mut svm, taker_balance, &taker_state);
    let tracked = [
        market,
        maker_order,
        price_level,
        maker_balance,
        taker_balance,
    ];
    let before = account_data_snapshot(&svm, &tracked);

    let result = send_match_limit_order(
        &mut svm,
        &taker,
        market,
        maker_order,
        outcomia::state::OrderSide::Bid,
        30_000_000,
        MATCH_TAKER_QUANTITY,
    );

    assert!(result.is_err());
    assert_eq!(account_data_snapshot(&svm, &tracked), before);
}

#[test]
fn same_side_match_is_rejected_without_mutation() {
    let MatchFixture {
        mut svm,
        taker,
        market,
        maker_order,
        price_level,
        maker_balance,
        taker_balance,
        ..
    } = setup_partial_match(outcomia::state::OrderSide::Ask);
    let tracked = [
        market,
        maker_order,
        price_level,
        maker_balance,
        taker_balance,
    ];
    let before = account_data_snapshot(&svm, &tracked);

    let result = send_match_limit_order(
        &mut svm,
        &taker,
        market,
        maker_order,
        outcomia::state::OrderSide::Ask,
        20_000_000,
        MATCH_TAKER_QUANTITY,
    );

    assert!(result.is_err());
    assert_eq!(account_data_snapshot(&svm, &tracked), before);
}

#[test]
fn matching_rejects_self_trade_without_mutation() {
    let MatchFixture {
        mut svm,
        maker,
        market,
        maker_order,
        price_level,
        maker_balance,
        ..
    } = setup_partial_match(outcomia::state::OrderSide::Ask);
    let tracked = [market, maker_order, price_level, maker_balance];
    let before = account_data_snapshot(&svm, &tracked);

    let result = send_match_limit_order(
        &mut svm,
        &maker,
        market,
        maker_order,
        outcomia::state::OrderSide::Bid,
        30_000_000,
        MATCH_TAKER_QUANTITY,
    );

    assert!(result.is_err());
    assert_eq!(account_data_snapshot(&svm, &tracked), before);
}

#[test]
fn full_fill_removes_the_only_maker_and_closes_its_price_level() {
    let MatchFixture {
        mut svm,
        maker,
        taker,
        market,
        maker_order,
        price_level,
        taker_balance,
        ..
    } = setup_partial_match(outcomia::state::OrderSide::Ask);

    // The partial-fill fixture intentionally starts with only 100 quote units;
    // the complete five-base fill at price 25 requires 125.
    let mut taker_state = load_trader_balance(&svm, market, taker.pubkey());
    taker_state.quote_free = 200_000_000;
    store_trader_balance(&mut svm, taker_balance, &taker_state);

    let result = send_match_limit_order_with_removal_accounts(
        &mut svm,
        &taker,
        market,
        maker_order,
        outcomia::state::OrderSide::Bid,
        30_000_000,
        MATCH_MAKER_QUANTITY,
        None,
        None,
        Some(maker.pubkey()),
    );
    assert!(result.is_ok(), "full maker fill failed: {result:?}");

    let maker_order_state = load_order(&svm, maker_order);
    let maker_state = load_trader_balance(&svm, market, maker.pubkey());
    let taker_state = load_trader_balance(&svm, market, taker.pubkey());
    let market_state = load_market(&svm, market);

    assert_eq!(maker_order_state.remaining_quantity, 0);
    assert_eq!(maker_order_state.locked_collateral, 0);
    assert_eq!(maker_order_state.previous_order, None);
    assert_eq!(maker_order_state.next_order, None);
    assert_eq!(
        maker_order_state.status,
        outcomia::state::OrderStatus::Filled
    );
    assert_eq!(maker_state.base_locked, 0);
    assert_eq!(maker_state.quote_free, 125_000_000);
    assert_eq!(taker_state.quote_free, 75_000_000);
    assert_eq!(taker_state.base_free, MATCH_MAKER_QUANTITY);
    assert_eq!(market_state.best_ask, None);
    assert_eq!(market_state.open_order_count, 0);
    assert!(svm.get_account(&price_level).is_none());
}

#[test]
fn full_fill_promotes_the_next_fifo_maker_at_the_same_price() {
    let ActiveMarketFixture {
        mut svm,
        payer: maker,
        market,
        ..
    } = setup_active_market(6, 1_000_000, 1_000_000);

    let (first_order, first_result) = send_insert_limit_order(
        &mut svm,
        &maker,
        market,
        outcomia::state::OrderSide::Ask,
        MATCH_PRICE,
        MATCH_MAKER_QUANTITY,
        None,
        None,
    );
    assert!(first_result.is_ok(), "first maker failed: {first_result:?}");

    let (second_order, second_result) = send_append_limit_order(
        &mut svm,
        &maker,
        market,
        outcomia::state::OrderSide::Ask,
        MATCH_PRICE,
        MATCH_MAKER_QUANTITY,
        first_order,
    );
    assert!(
        second_result.is_ok(),
        "second maker failed: {second_result:?}"
    );

    let taker = Keypair::new();
    svm.airdrop(&taker.pubkey(), 1_000_000_000).unwrap();
    set_trader_balance(
        &mut svm,
        market,
        maker.pubkey(),
        0,
        MATCH_MAKER_QUANTITY * 2,
        0,
        0,
    );
    set_trader_balance(&mut svm, market, taker.pubkey(), 0, 0, 200_000_000, 0);

    let price_level = load_order(&svm, first_order).price_level;
    let result = send_match_limit_order_with_removal_accounts(
        &mut svm,
        &taker,
        market,
        first_order,
        outcomia::state::OrderSide::Bid,
        30_000_000,
        MATCH_MAKER_QUANTITY,
        Some(second_order),
        None,
        None,
    );
    assert!(result.is_ok(), "FIFO-head fill failed: {result:?}");

    let first = load_order(&svm, first_order);
    let second = load_order(&svm, second_order);
    let level = load_price_level(&svm, price_level);
    let market_state = load_market(&svm, market);

    assert_eq!(first.status, outcomia::state::OrderStatus::Filled);
    assert_eq!(first.remaining_quantity, 0);
    assert_eq!(first.next_order, None);
    assert_eq!(second.status, outcomia::state::OrderStatus::Open);
    assert_eq!(second.previous_order, None);
    assert_eq!(level.first_order, Some(second_order));
    assert_eq!(level.last_order, Some(second_order));
    assert_eq!(level.order_count, 1);
    assert_eq!(level.total_remaining_quantity, MATCH_MAKER_QUANTITY);
    assert_eq!(market_state.best_ask, Some(MATCH_PRICE));
    assert_eq!(market_state.open_order_count, 1);

    let maker_balance = load_trader_balance(&svm, market, maker.pubkey());
    assert_eq!(maker_balance.base_locked, MATCH_MAKER_QUANTITY);
    assert_eq!(maker_balance.quote_free, 125_000_000);
}

#[test]
fn full_fill_of_best_level_promotes_the_next_worse_price() {
    let ActiveMarketFixture {
        mut svm,
        payer: maker,
        market,
        ..
    } = setup_active_market(6, 1_000_000, 1_000_000);
    let worse_price = 30_000_000;

    let (best_order, best_result) = send_insert_limit_order(
        &mut svm,
        &maker,
        market,
        outcomia::state::OrderSide::Ask,
        MATCH_PRICE,
        MATCH_MAKER_QUANTITY,
        None,
        None,
    );
    assert!(best_result.is_ok(), "best maker failed: {best_result:?}");
    let best_level = load_order(&svm, best_order).price_level;

    let (worse_order, worse_result) = send_insert_limit_order(
        &mut svm,
        &maker,
        market,
        outcomia::state::OrderSide::Ask,
        worse_price,
        MATCH_MAKER_QUANTITY,
        Some(best_level),
        None,
    );
    assert!(worse_result.is_ok(), "worse maker failed: {worse_result:?}");
    let worse_level = load_order(&svm, worse_order).price_level;

    let taker = Keypair::new();
    svm.airdrop(&taker.pubkey(), 1_000_000_000).unwrap();
    set_trader_balance(
        &mut svm,
        market,
        maker.pubkey(),
        0,
        MATCH_MAKER_QUANTITY * 2,
        0,
        0,
    );
    set_trader_balance(&mut svm, market, taker.pubkey(), 0, 0, 200_000_000, 0);

    let result = send_match_limit_order_with_removal_accounts(
        &mut svm,
        &taker,
        market,
        best_order,
        outcomia::state::OrderSide::Bid,
        35_000_000,
        MATCH_MAKER_QUANTITY,
        None,
        Some(worse_level),
        Some(maker.pubkey()),
    );
    assert!(result.is_ok(), "best-level fill failed: {result:?}");

    let market_state = load_market(&svm, market);
    let promoted_level = load_price_level(&svm, worse_level);
    assert!(svm.get_account(&best_level).is_none());
    assert_eq!(
        load_order(&svm, best_order).status,
        outcomia::state::OrderStatus::Filled
    );
    assert_eq!(
        load_order(&svm, worse_order).status,
        outcomia::state::OrderStatus::Open
    );
    assert_eq!(market_state.best_ask, Some(worse_price));
    assert_eq!(market_state.open_order_count, 1);
    assert_eq!(promoted_level.better_price, None);
    assert_eq!(promoted_level.worse_price, None);
}

#[test]
fn larger_taker_quantity_fills_one_maker_without_debiting_the_remainder() {
    let MatchFixture {
        mut svm,
        maker,
        taker,
        market,
        maker_order,
        price_level,
        taker_balance,
        ..
    } = setup_partial_match(outcomia::state::OrderSide::Ask);
    let submitted_quantity = MATCH_MAKER_QUANTITY + 2_000_000;

    set_trader_balance(&mut svm, market, taker.pubkey(), 0, 0, 200_000_000, 0);
    let result = send_match_limit_order_with_removal_accounts(
        &mut svm,
        &taker,
        market,
        maker_order,
        outcomia::state::OrderSide::Bid,
        30_000_000,
        submitted_quantity,
        None,
        None,
        Some(maker.pubkey()),
    );
    assert!(result.is_ok(), "larger taker fill failed: {result:?}");

    let taker_state = load_trader_balance(&svm, market, taker.pubkey());
    assert_eq!(taker_state.base_free, MATCH_MAKER_QUANTITY);
    assert_eq!(taker_state.quote_free, 75_000_000);
    assert_eq!(load_market(&svm, market).open_order_count, 0);
    assert_eq!(
        load_order(&svm, maker_order).status,
        outcomia::state::OrderStatus::Filled
    );
    assert!(svm.get_account(&price_level).is_none());
    assert_eq!(
        taker_balance,
        outcomia::derive_trader_balance_pda(&outcomia::id(), &market, &taker.pubkey(),).0
    );
}

#[test]
fn final_bid_fill_returns_fixed_point_rounding_dust() {
    let ActiveMarketFixture {
        mut svm,
        payer: maker,
        market,
        ..
    } = setup_active_market(1, 15, 1);
    // Base scale 10: price 15 locks floor(15 * 2 / 10) = 3 quote atoms, but
    // each one-unit fill costs floor(15 / 10) = 1, leaving 1 atom of dust.
    let price = 15;
    let maker_quantity = 2;

    let (maker_order, placement_result) = send_insert_limit_order(
        &mut svm,
        &maker,
        market,
        outcomia::state::OrderSide::Bid,
        price,
        maker_quantity,
        None,
        None,
    );
    assert!(
        placement_result.is_ok(),
        "maker placement failed: {placement_result:?}"
    );

    let taker = Keypair::new();
    svm.airdrop(&taker.pubkey(), 1_000_000_000).unwrap();
    set_trader_balance(&mut svm, market, maker.pubkey(), 0, 0, 0, 3);
    set_trader_balance(&mut svm, market, taker.pubkey(), 2, 0, 0, 0);
    back_market_claims(&mut svm, market, &[maker.pubkey(), taker.pubkey()]);
    assert_market_asset_conservation(&svm, market, &[maker.pubkey(), taker.pubkey()]);

    let partial_result = send_match_limit_order(
        &mut svm,
        &taker,
        market,
        maker_order,
        outcomia::state::OrderSide::Ask,
        price,
        1,
    );
    assert!(
        partial_result.is_ok(),
        "partial fill failed: {partial_result:?}"
    );
    assert_eq!(load_order(&svm, maker_order).locked_collateral, 2);
    assert_market_asset_conservation(&svm, market, &[maker.pubkey(), taker.pubkey()]);

    let price_level = load_order(&svm, maker_order).price_level;
    let final_result = send_match_limit_order_with_removal_accounts(
        &mut svm,
        &taker,
        market,
        maker_order,
        outcomia::state::OrderSide::Ask,
        price,
        1,
        None,
        None,
        Some(maker.pubkey()),
    );
    assert!(final_result.is_ok(), "final fill failed: {final_result:?}");

    let maker_state = load_trader_balance(&svm, market, maker.pubkey());
    let taker_state = load_trader_balance(&svm, market, taker.pubkey());
    assert_eq!(maker_state.quote_locked, 0);
    assert_eq!(maker_state.quote_free, 1);
    assert_eq!(maker_state.base_free, 2);
    assert_eq!(taker_state.base_free, 0);
    assert_eq!(taker_state.quote_free, 2);
    assert_eq!(
        load_order(&svm, maker_order).status,
        outcomia::state::OrderStatus::Filled
    );
    assert_eq!(load_market(&svm, market).best_bid, None);
    assert!(svm.get_account(&price_level).is_none());
    assert_market_asset_conservation(&svm, market, &[maker.pubkey(), taker.pubkey()]);
}

#[test]
fn bid_taker_pays_quote_fee_and_preserves_asset_conservation() {
    let MatchFixture {
        mut svm,
        maker,
        taker,
        market,
        maker_order,
        ..
    } = setup_partial_match(outcomia::state::OrderSide::Ask);
    store_protocol_config(&mut svm, maker.pubkey(), 25);

    let result = send_match_limit_order(
        &mut svm,
        &taker,
        market,
        maker_order,
        outcomia::state::OrderSide::Bid,
        30_000_000,
        MATCH_TAKER_QUANTITY,
    );
    assert!(result.is_ok(), "fee-bearing bid failed: {result:?}");

    let maker_balance = load_trader_balance(&svm, market, maker.pubkey());
    let taker_balance = load_trader_balance(&svm, market, taker.pubkey());
    let market_fees = outcomia::derive_market_fees_pda(&outcomia::id(), &market).0;
    let fee_state = load_market_fees(&svm, market_fees);
    let event = support::events::single_event::<outcomia::events::FillEvent>(&result);

    assert_eq!(event.quote_quantity, 50_000_000);
    assert_eq!(event.taker_fee_quote, 125_000);
    assert_eq!(maker_balance.quote_free, 50_000_000);
    assert_eq!(taker_balance.quote_free, 49_875_000);
    assert_eq!(taker_balance.base_free, MATCH_TAKER_QUANTITY);
    assert_eq!(fee_state.accrued_quote_fees, 125_000);
    assert_market_asset_conservation(&svm, market, &[maker.pubkey(), taker.pubkey()]);
}

#[test]
fn ask_taker_receives_net_quote_and_preserves_asset_conservation() {
    let MatchFixture {
        mut svm,
        maker,
        taker,
        market,
        maker_order,
        ..
    } = setup_partial_match(outcomia::state::OrderSide::Bid);
    store_protocol_config(&mut svm, maker.pubkey(), 25);

    let result = send_match_limit_order(
        &mut svm,
        &taker,
        market,
        maker_order,
        outcomia::state::OrderSide::Ask,
        20_000_000,
        MATCH_TAKER_QUANTITY,
    );
    assert!(result.is_ok(), "fee-bearing ask failed: {result:?}");

    let maker_balance = load_trader_balance(&svm, market, maker.pubkey());
    let taker_balance = load_trader_balance(&svm, market, taker.pubkey());
    let market_fees = outcomia::derive_market_fees_pda(&outcomia::id(), &market).0;
    let fee_state = load_market_fees(&svm, market_fees);
    let event = support::events::single_event::<outcomia::events::FillEvent>(&result);

    assert_eq!(event.quote_quantity, 50_000_000);
    assert_eq!(event.taker_fee_quote, 125_000);
    assert_eq!(maker_balance.quote_locked, 75_000_000);
    assert_eq!(maker_balance.base_free, MATCH_TAKER_QUANTITY);
    assert_eq!(taker_balance.quote_free, 49_875_000);
    assert_eq!(taker_balance.base_free, 8_000_000);
    assert_eq!(fee_state.accrued_quote_fees, 125_000);
    assert_market_asset_conservation(&svm, market, &[maker.pubkey(), taker.pubkey()]);
}

#[test]
fn bid_taker_must_cover_gross_quote_plus_fee() {
    let MatchFixture {
        mut svm,
        maker,
        taker,
        market,
        maker_order,
        price_level,
        maker_balance,
        taker_balance,
    } = setup_partial_match(outcomia::state::OrderSide::Ask);
    store_protocol_config(&mut svm, maker.pubkey(), 25);
    set_trader_balance(&mut svm, market, taker.pubkey(), 0, 0, 50_000_000, 0);
    back_market_claims(&mut svm, market, &[maker.pubkey(), taker.pubkey()]);

    let market_fees = outcomia::derive_market_fees_pda(&outcomia::id(), &market).0;
    let tracked = [
        market,
        market_fees,
        maker_order,
        price_level,
        maker_balance,
        taker_balance,
    ];
    let before = account_data_snapshot(&svm, &tracked);

    let result = send_match_limit_order(
        &mut svm,
        &taker,
        market,
        maker_order,
        outcomia::state::OrderSide::Bid,
        30_000_000,
        MATCH_TAKER_QUANTITY,
    );

    assert!(result.is_err(), "bid without fee funds succeeded");
    assert_eq!(account_data_snapshot(&svm, &tracked), before);
    assert_market_asset_conservation(&svm, market, &[maker.pubkey(), taker.pubkey()]);
}

#[test]
fn fee_accumulator_overflow_rolls_back_the_fill() {
    let MatchFixture {
        mut svm,
        maker,
        taker,
        market,
        maker_order,
        price_level,
        maker_balance,
        taker_balance,
    } = setup_partial_match(outcomia::state::OrderSide::Ask);
    store_protocol_config(&mut svm, maker.pubkey(), 25);

    let market_fees = outcomia::derive_market_fees_pda(&outcomia::id(), &market).0;
    let mut fee_state = load_market_fees(&svm, market_fees);
    fee_state.accrued_quote_fees = u64::MAX;
    store_market_fees(&mut svm, market_fees, &fee_state);

    let tracked = [
        market,
        market_fees,
        maker_order,
        price_level,
        maker_balance,
        taker_balance,
    ];
    let before = account_data_snapshot(&svm, &tracked);

    let result = send_match_limit_order(
        &mut svm,
        &taker,
        market,
        maker_order,
        outcomia::state::OrderSide::Bid,
        30_000_000,
        MATCH_TAKER_QUANTITY,
    );

    assert!(result.is_err(), "overflowing fee accrual succeeded");
    assert_eq!(account_data_snapshot(&svm, &tracked), before);
}

#[test]
fn full_fill_requires_the_stored_fifo_successor_without_mutation() {
    let ActiveMarketFixture {
        mut svm,
        payer: maker,
        market,
        ..
    } = setup_active_market(6, 1_000_000, 1_000_000);
    let (first_order, first_result) = send_insert_limit_order(
        &mut svm,
        &maker,
        market,
        outcomia::state::OrderSide::Ask,
        MATCH_PRICE,
        MATCH_MAKER_QUANTITY,
        None,
        None,
    );
    assert!(first_result.is_ok());
    let (second_order, second_result) = send_append_limit_order(
        &mut svm,
        &maker,
        market,
        outcomia::state::OrderSide::Ask,
        MATCH_PRICE,
        MATCH_MAKER_QUANTITY,
        first_order,
    );
    assert!(second_result.is_ok());

    let taker = Keypair::new();
    svm.airdrop(&taker.pubkey(), 1_000_000_000).unwrap();
    let maker_balance = set_trader_balance(
        &mut svm,
        market,
        maker.pubkey(),
        0,
        MATCH_MAKER_QUANTITY * 2,
        0,
        0,
    );
    let taker_balance = set_trader_balance(&mut svm, market, taker.pubkey(), 0, 0, 200_000_000, 0);
    let price_level = load_order(&svm, first_order).price_level;
    let tracked = [
        market,
        first_order,
        second_order,
        price_level,
        maker_balance,
        taker_balance,
    ];
    let before = account_data_snapshot(&svm, &tracked);

    let result = send_match_limit_order_with_removal_accounts(
        &mut svm,
        &taker,
        market,
        first_order,
        outcomia::state::OrderSide::Bid,
        30_000_000,
        MATCH_MAKER_QUANTITY,
        None,
        None,
        None,
    );

    assert!(
        result.is_err(),
        "full fill accepted without its FIFO successor"
    );
    assert_eq!(account_data_snapshot(&svm, &tracked), before);
}

#[test]
fn removing_best_level_requires_its_stored_worse_level_without_mutation() {
    let ActiveMarketFixture {
        mut svm,
        payer: maker,
        market,
        ..
    } = setup_active_market(6, 1_000_000, 1_000_000);
    let worse_price = 30_000_000;
    let (best_order, best_result) = send_insert_limit_order(
        &mut svm,
        &maker,
        market,
        outcomia::state::OrderSide::Ask,
        MATCH_PRICE,
        MATCH_MAKER_QUANTITY,
        None,
        None,
    );
    assert!(best_result.is_ok());
    let best_level = load_order(&svm, best_order).price_level;
    let (worse_order, worse_result) = send_insert_limit_order(
        &mut svm,
        &maker,
        market,
        outcomia::state::OrderSide::Ask,
        worse_price,
        MATCH_MAKER_QUANTITY,
        Some(best_level),
        None,
    );
    assert!(worse_result.is_ok());
    let worse_level = load_order(&svm, worse_order).price_level;

    let taker = Keypair::new();
    svm.airdrop(&taker.pubkey(), 1_000_000_000).unwrap();
    let maker_balance = set_trader_balance(
        &mut svm,
        market,
        maker.pubkey(),
        0,
        MATCH_MAKER_QUANTITY * 2,
        0,
        0,
    );
    let taker_balance = set_trader_balance(&mut svm, market, taker.pubkey(), 0, 0, 200_000_000, 0);
    let tracked = [
        market,
        best_order,
        worse_order,
        best_level,
        worse_level,
        maker_balance,
        taker_balance,
    ];
    let before = account_data_snapshot(&svm, &tracked);

    let result = send_match_limit_order_with_removal_accounts(
        &mut svm,
        &taker,
        market,
        best_order,
        outcomia::state::OrderSide::Bid,
        35_000_000,
        MATCH_MAKER_QUANTITY,
        None,
        None,
        Some(maker.pubkey()),
    );

    assert!(
        result.is_err(),
        "best level was removed without its worse neighbor"
    );
    assert_eq!(account_data_snapshot(&svm, &tracked), before);
}

#[test]
fn empty_level_rejects_wrong_rent_recipient_without_mutation() {
    let MatchFixture {
        mut svm,
        maker,
        taker,
        market,
        maker_order,
        price_level,
        maker_balance,
        taker_balance,
    } = setup_partial_match(outcomia::state::OrderSide::Ask);
    set_trader_balance(&mut svm, market, taker.pubkey(), 0, 0, 200_000_000, 0);
    let tracked = [
        market,
        maker_order,
        price_level,
        maker_balance,
        taker_balance,
    ];
    let before = account_data_snapshot(&svm, &tracked);

    let result = send_match_limit_order_with_removal_accounts(
        &mut svm,
        &taker,
        market,
        maker_order,
        outcomia::state::OrderSide::Bid,
        30_000_000,
        MATCH_MAKER_QUANTITY,
        None,
        None,
        Some(taker.pubkey()),
    );

    assert!(
        result.is_err(),
        "wrong price-level rent recipient was accepted"
    );
    assert_eq!(account_data_snapshot(&svm, &tracked), before);
    assert_eq!(load_order(&svm, maker_order).owner, maker.pubkey());
}

#[test]
fn matching_is_rejected_while_market_is_paused() {
    let MatchFixture {
        mut svm,
        maker,
        taker,
        market,
        maker_order,
        price_level,
        maker_balance,
        taker_balance,
    } = setup_partial_match(outcomia::state::OrderSide::Ask);
    let pause_result = send_pause_market(&mut svm, &maker, market);
    assert!(pause_result.is_ok(), "pause failed: {pause_result:?}");
    let tracked = [
        market,
        maker_order,
        price_level,
        maker_balance,
        taker_balance,
    ];
    let before = account_data_snapshot(&svm, &tracked);

    let result = send_match_limit_order(
        &mut svm,
        &taker,
        market,
        maker_order,
        outcomia::state::OrderSide::Bid,
        30_000_000,
        MATCH_TAKER_QUANTITY,
    );

    assert!(result.is_err());
    assert_eq!(account_data_snapshot(&svm, &tracked), before);
}

#[test]
fn matching_cannot_skip_fifo_head() {
    let ActiveMarketFixture {
        mut svm,
        payer: first_maker,
        market,
        ..
    } = setup_active_market(6, 1_000_000, 1_000_000);
    let (first_order, first_result) = send_insert_limit_order(
        &mut svm,
        &first_maker,
        market,
        outcomia::state::OrderSide::Ask,
        MATCH_PRICE,
        MATCH_MAKER_QUANTITY,
        None,
        None,
    );
    assert!(first_result.is_ok());

    let second_maker = Keypair::new();
    svm.airdrop(&second_maker.pubkey(), 1_000_000_000).unwrap();
    let (second_order, second_result) = send_append_limit_order(
        &mut svm,
        &second_maker,
        market,
        outcomia::state::OrderSide::Ask,
        MATCH_PRICE,
        MATCH_MAKER_QUANTITY,
        first_order,
    );
    assert!(second_result.is_ok());

    let taker = Keypair::new();
    svm.airdrop(&taker.pubkey(), 1_000_000_000).unwrap();
    let result = send_match_limit_order(
        &mut svm,
        &taker,
        market,
        second_order,
        outcomia::state::OrderSide::Bid,
        30_000_000,
        MATCH_TAKER_QUANTITY,
    );

    assert!(result.is_err());
    assert_eq!(
        load_order(&svm, second_order).remaining_quantity,
        MATCH_MAKER_QUANTITY
    );
}

#[test]
fn matching_cannot_skip_better_price_level() {
    let ActiveMarketFixture {
        mut svm,
        payer: maker,
        market,
        ..
    } = setup_active_market(6, 1_000_000, 1_000_000);
    let (best_order, best_result) = send_insert_limit_order(
        &mut svm,
        &maker,
        market,
        outcomia::state::OrderSide::Ask,
        MATCH_PRICE,
        MATCH_MAKER_QUANTITY,
        None,
        None,
    );
    assert!(best_result.is_ok());
    let best_level = load_order(&svm, best_order).price_level;

    let worse_price = 30_000_000;
    let (worse_order, worse_result) = send_insert_limit_order(
        &mut svm,
        &maker,
        market,
        outcomia::state::OrderSide::Ask,
        worse_price,
        MATCH_MAKER_QUANTITY,
        Some(best_level),
        None,
    );
    assert!(worse_result.is_ok());

    let taker = Keypair::new();
    svm.airdrop(&taker.pubkey(), 1_000_000_000).unwrap();
    let result = send_match_limit_order(
        &mut svm,
        &taker,
        market,
        worse_order,
        outcomia::state::OrderSide::Bid,
        35_000_000,
        MATCH_TAKER_QUANTITY,
    );

    assert!(result.is_err());
    assert_eq!(
        load_order(&svm, worse_order).remaining_quantity,
        MATCH_MAKER_QUANTITY
    );
}
#[test]
fn batch_match_consumes_same_price_fifo_head_then_partially_fills_successor() {
    let ActiveMarketFixture {
        mut svm,
        payer: first_maker,
        market,
        ..
    } = setup_active_market(6, 1_000_000, 1_000_000);
    store_protocol_config(&mut svm, first_maker.pubkey(), 25);

    let (first_order, first_result) = send_insert_limit_order(
        &mut svm,
        &first_maker,
        market,
        outcomia::state::OrderSide::Ask,
        MATCH_PRICE,
        MATCH_MAKER_QUANTITY,
        None,
        None,
    );
    assert!(first_result.is_ok(), "first maker failed: {first_result:?}");

    let second_maker = Keypair::new();
    svm.airdrop(&second_maker.pubkey(), 1_000_000_000).unwrap();
    let (second_order, second_result) = send_append_limit_order(
        &mut svm,
        &second_maker,
        market,
        outcomia::state::OrderSide::Ask,
        MATCH_PRICE,
        MATCH_MAKER_QUANTITY,
        first_order,
    );
    assert!(
        second_result.is_ok(),
        "second maker failed: {second_result:?}"
    );

    let taker = Keypair::new();
    svm.airdrop(&taker.pubkey(), 1_000_000_000).unwrap();
    set_trader_balance(
        &mut svm,
        market,
        first_maker.pubkey(),
        0,
        MATCH_MAKER_QUANTITY,
        0,
        0,
    );
    set_trader_balance(
        &mut svm,
        market,
        second_maker.pubkey(),
        0,
        MATCH_MAKER_QUANTITY,
        0,
        0,
    );
    set_trader_balance(&mut svm, market, taker.pubkey(), 0, 0, 300_000_000, 0);
    back_market_claims(
        &mut svm,
        market,
        &[first_maker.pubkey(), second_maker.pubkey(), taker.pubkey()],
    );
    assert_market_asset_conservation(
        &svm,
        market,
        &[first_maker.pubkey(), second_maker.pubkey(), taker.pubkey()],
    );

    let price_level = load_order(&svm, first_order).price_level;
    let result = send_match_limit_order_batch(
        &mut svm,
        &taker,
        market,
        &[
            BatchMatchStep {
                maker_order: first_order,
                taker_side: outcomia::state::OrderSide::Bid,
                limit_price: 30_000_000,
                quantity: 8_000_000,
                next_order: Some(second_order),
                worse_level: None,
                level_rent_recipient: None,
            },
            BatchMatchStep {
                maker_order: second_order,
                taker_side: outcomia::state::OrderSide::Bid,
                limit_price: 30_000_000,
                quantity: 3_000_000,
                next_order: None,
                worse_level: None,
                level_rent_recipient: None,
            },
        ],
    );
    assert!(result.is_ok(), "same-level batch failed: {result:?}");

    let events = support::events::events::<outcomia::events::FillEvent>(&result);
    assert_eq!(events.len(), 2);
    assert_eq!(events[0].maker_order, first_order);
    assert_eq!(events[0].taker_fee_quote, 312_500);
    assert_eq!(events[0].maker_remaining_quantity, 0);
    assert_eq!(events[0].taker_remaining_quantity, 3_000_000);
    assert_eq!(events[1].maker_order, second_order);
    assert_eq!(events[1].taker_fee_quote, 187_500);
    assert_eq!(events[1].maker_remaining_quantity, 2_000_000);
    assert_eq!(events[1].taker_remaining_quantity, 0);

    let first = load_order(&svm, first_order);
    let second = load_order(&svm, second_order);
    let level = load_price_level(&svm, price_level);
    let market_state = load_market(&svm, market);
    let first_balance = load_trader_balance(&svm, market, first_maker.pubkey());
    let second_balance = load_trader_balance(&svm, market, second_maker.pubkey());
    let taker_balance = load_trader_balance(&svm, market, taker.pubkey());
    let market_fees = outcomia::derive_market_fees_pda(&outcomia::id(), &market).0;
    let fee_state = load_market_fees(&svm, market_fees);

    assert_eq!(first.status, outcomia::state::OrderStatus::Filled);
    assert_eq!(first.remaining_quantity, 0);
    assert_eq!(second.status, outcomia::state::OrderStatus::Open);
    assert_eq!(second.previous_order, None);
    assert_eq!(second.remaining_quantity, 2_000_000);
    assert_eq!(second.locked_collateral, 2_000_000);
    assert_eq!(level.first_order, Some(second_order));
    assert_eq!(level.last_order, Some(second_order));
    assert_eq!(level.order_count, 1);
    assert_eq!(level.total_remaining_quantity, 2_000_000);
    assert_eq!(market_state.best_ask, Some(MATCH_PRICE));
    assert_eq!(market_state.open_order_count, 1);
    assert_eq!(first_balance.base_locked, 0);
    assert_eq!(first_balance.quote_free, 125_000_000);
    assert_eq!(second_balance.base_locked, 2_000_000);
    assert_eq!(second_balance.quote_free, 75_000_000);
    assert_eq!(taker_balance.base_free, 8_000_000);
    assert_eq!(taker_balance.quote_free, 99_500_000);
    assert_eq!(fee_state.accrued_quote_fees, 500_000);
    assert_market_asset_conservation(
        &svm,
        market,
        &[first_maker.pubkey(), second_maker.pubkey(), taker.pubkey()],
    );
}

#[test]
fn batch_match_closes_best_level_then_partially_fills_worse_level() {
    let ActiveMarketFixture {
        mut svm,
        payer: best_maker,
        market,
        ..
    } = setup_active_market(6, 1_000_000, 1_000_000);
    let worse_price = 30_000_000;

    let (best_order, best_result) = send_insert_limit_order(
        &mut svm,
        &best_maker,
        market,
        outcomia::state::OrderSide::Ask,
        MATCH_PRICE,
        MATCH_MAKER_QUANTITY,
        None,
        None,
    );
    assert!(best_result.is_ok(), "best maker failed: {best_result:?}");
    let best_level = load_order(&svm, best_order).price_level;

    let worse_maker = Keypair::new();
    svm.airdrop(&worse_maker.pubkey(), 1_000_000_000).unwrap();
    let (worse_order, worse_result) = send_insert_limit_order(
        &mut svm,
        &worse_maker,
        market,
        outcomia::state::OrderSide::Ask,
        worse_price,
        MATCH_MAKER_QUANTITY,
        Some(best_level),
        None,
    );
    assert!(worse_result.is_ok(), "worse maker failed: {worse_result:?}");
    let worse_level = load_order(&svm, worse_order).price_level;

    let taker = Keypair::new();
    svm.airdrop(&taker.pubkey(), 1_000_000_000).unwrap();
    set_trader_balance(
        &mut svm,
        market,
        best_maker.pubkey(),
        0,
        MATCH_MAKER_QUANTITY,
        0,
        0,
    );
    set_trader_balance(
        &mut svm,
        market,
        worse_maker.pubkey(),
        0,
        MATCH_MAKER_QUANTITY,
        0,
        0,
    );
    set_trader_balance(&mut svm, market, taker.pubkey(), 0, 0, 250_000_000, 0);
    back_market_claims(
        &mut svm,
        market,
        &[best_maker.pubkey(), worse_maker.pubkey(), taker.pubkey()],
    );
    assert_market_asset_conservation(
        &svm,
        market,
        &[best_maker.pubkey(), worse_maker.pubkey(), taker.pubkey()],
    );

    let result = send_match_limit_order_batch(
        &mut svm,
        &taker,
        market,
        &[
            BatchMatchStep {
                maker_order: best_order,
                taker_side: outcomia::state::OrderSide::Bid,
                limit_price: 35_000_000,
                quantity: 7_000_000,
                next_order: None,
                worse_level: Some(worse_level),
                level_rent_recipient: Some(best_maker.pubkey()),
            },
            BatchMatchStep {
                maker_order: worse_order,
                taker_side: outcomia::state::OrderSide::Bid,
                limit_price: 35_000_000,
                quantity: 2_000_000,
                next_order: None,
                worse_level: None,
                level_rent_recipient: None,
            },
        ],
    );
    assert!(result.is_ok(), "cross-level batch failed: {result:?}");

    let best = load_order(&svm, best_order);
    let worse = load_order(&svm, worse_order);
    let promoted_level = load_price_level(&svm, worse_level);
    let market_state = load_market(&svm, market);
    let best_balance = load_trader_balance(&svm, market, best_maker.pubkey());
    let worse_balance = load_trader_balance(&svm, market, worse_maker.pubkey());
    let taker_balance = load_trader_balance(&svm, market, taker.pubkey());

    assert_eq!(best.status, outcomia::state::OrderStatus::Filled);
    assert_eq!(worse.status, outcomia::state::OrderStatus::Open);
    assert_eq!(worse.remaining_quantity, 3_000_000);
    assert_eq!(worse.locked_collateral, 3_000_000);
    assert!(svm.get_account(&best_level).is_none());
    assert_eq!(promoted_level.better_price, None);
    assert_eq!(promoted_level.worse_price, None);
    assert_eq!(promoted_level.total_remaining_quantity, 3_000_000);
    assert_eq!(market_state.best_ask, Some(worse_price));
    assert_eq!(market_state.open_order_count, 1);
    assert_eq!(best_balance.quote_free, 125_000_000);
    assert_eq!(worse_balance.quote_free, 60_000_000);
    assert_eq!(taker_balance.base_free, 7_000_000);
    assert_eq!(taker_balance.quote_free, 65_000_000);
    assert_market_asset_conservation(
        &svm,
        market,
        &[best_maker.pubkey(), worse_maker.pubkey(), taker.pubkey()],
    );
}

#[test]
fn failed_later_batch_match_rolls_back_earlier_fill_and_level_close() {
    let ActiveMarketFixture {
        mut svm,
        payer: best_maker,
        market,
        ..
    } = setup_active_market(6, 1_000_000, 1_000_000);
    let worse_price = 30_000_000;

    let (best_order, best_result) = send_insert_limit_order(
        &mut svm,
        &best_maker,
        market,
        outcomia::state::OrderSide::Ask,
        MATCH_PRICE,
        MATCH_MAKER_QUANTITY,
        None,
        None,
    );
    assert!(best_result.is_ok());
    let best_level = load_order(&svm, best_order).price_level;

    let worse_maker = Keypair::new();
    svm.airdrop(&worse_maker.pubkey(), 1_000_000_000).unwrap();
    let (worse_order, worse_result) = send_insert_limit_order(
        &mut svm,
        &worse_maker,
        market,
        outcomia::state::OrderSide::Ask,
        worse_price,
        MATCH_MAKER_QUANTITY,
        Some(best_level),
        None,
    );
    assert!(worse_result.is_ok());
    let worse_level = load_order(&svm, worse_order).price_level;

    let taker = Keypair::new();
    svm.airdrop(&taker.pubkey(), 1_000_000_000).unwrap();
    let best_balance = set_trader_balance(
        &mut svm,
        market,
        best_maker.pubkey(),
        0,
        MATCH_MAKER_QUANTITY,
        0,
        0,
    );
    let worse_balance = set_trader_balance(
        &mut svm,
        market,
        worse_maker.pubkey(),
        0,
        MATCH_MAKER_QUANTITY,
        0,
        0,
    );
    let taker_balance = set_trader_balance(&mut svm, market, taker.pubkey(), 0, 0, 250_000_000, 0);
    back_market_claims(
        &mut svm,
        market,
        &[best_maker.pubkey(), worse_maker.pubkey(), taker.pubkey()],
    );
    assert_market_asset_conservation(
        &svm,
        market,
        &[best_maker.pubkey(), worse_maker.pubkey(), taker.pubkey()],
    );

    let tracked = [
        market,
        best_order,
        worse_order,
        best_level,
        worse_level,
        best_balance,
        worse_balance,
        taker_balance,
    ];
    let before = account_data_snapshot(&svm, &tracked);

    let result = send_match_limit_order_batch(
        &mut svm,
        &taker,
        market,
        &[
            BatchMatchStep {
                maker_order: best_order,
                taker_side: outcomia::state::OrderSide::Bid,
                limit_price: 35_000_000,
                quantity: 7_000_000,
                next_order: None,
                worse_level: Some(worse_level),
                level_rent_recipient: Some(best_maker.pubkey()),
            },
            BatchMatchStep {
                maker_order: worse_order,
                taker_side: outcomia::state::OrderSide::Bid,
                // Deliberately stale/non-crossing client input makes the
                // second instruction fail after the first would have succeeded.
                limit_price: 20_000_000,
                quantity: 2_000_000,
                next_order: None,
                worse_level: None,
                level_rent_recipient: None,
            },
        ],
    );

    assert!(
        result.is_err(),
        "invalid later match unexpectedly succeeded"
    );
    assert_eq!(account_data_snapshot(&svm, &tracked), before);
    assert_eq!(
        load_order(&svm, best_order).status,
        outcomia::state::OrderStatus::Open
    );
    assert_eq!(load_market(&svm, market).best_ask, Some(MATCH_PRICE));
    assert_market_asset_conservation(
        &svm,
        market,
        &[best_maker.pubkey(), worse_maker.pubkey(), taker.pubkey()],
    );
}

/// Builds one match instruction without submitting it so tests can compose the
/// same atomic match-then-place transaction used by the browser client.
fn build_atomic_match_instruction(
    svm: &LiteSVM,
    taker: &Keypair,
    market: Pubkey,
    step: BatchMatchStep,
) -> Instruction {
    let maker = load_order(svm, step.maker_order);
    let maker_balance =
        outcomia::derive_trader_balance_pda(&outcomia::id(), &market, &maker.owner).0;
    let taker_balance =
        outcomia::derive_trader_balance_pda(&outcomia::id(), &market, &taker.pubkey()).0;
    let protocol_config = protocol_config_address();
    let market_fees = outcomia::derive_market_fees_pda(&outcomia::id(), &market).0;

    Instruction::new_with_bytes(
        outcomia::id(),
        &outcomia::instruction::MatchLimitOrder {
            taker_side: step.taker_side,
            limit_price: step.limit_price,
            quantity: step.quantity,
            expected_fee_bps: configured_fee(svm),
        }
        .data(),
        outcomia::accounts::MatchLimitOrder {
            taker: taker.pubkey(),
            market,
            protocol_config,
            market_fees,
            maker_order: step.maker_order,
            maker_price_level: maker.price_level,
            next_order: step.next_order,
            worse_level: step.worse_level,
            level_rent_recipient: step.level_rent_recipient,
            maker_balance,
            taker_balance,
        }
        .to_account_metas(None),
    )
}

/// Builds a new-level remainder placement from the market state that exists
/// before matching. Matching changes only the opposing side and does not
/// advance `next_order_id`, so both derivations remain valid later in the same
/// transaction.
#[allow(clippy::too_many_arguments)]
fn build_atomic_remainder_insert_instruction(
    svm: &LiteSVM,
    trader: &Keypair,
    market: Pubkey,
    side: outcomia::state::OrderSide,
    price: u64,
    quantity: u64,
    better_level: Option<Pubkey>,
    worse_level: Option<Pubkey>,
) -> (Pubkey, Pubkey, Instruction) {
    let market_state = load_market(svm, market);
    let order = Pubkey::find_program_address(
        &[
            outcomia::constants::ORDER_SEED,
            market.as_ref(),
            market_state.next_order_id.to_le_bytes().as_ref(),
        ],
        &outcomia::id(),
    )
    .0;
    let price_level = outcomia::derive_price_level_pda(&outcomia::id(), &market, side, price).0;
    let trader_balance =
        outcomia::derive_trader_balance_pda(&outcomia::id(), &market, &trader.pubkey()).0;

    let instruction = Instruction::new_with_bytes(
        outcomia::id(),
        &outcomia::instruction::InsertLimitOrder {
            side,
            price,
            quantity,
        }
        .data(),
        outcomia::accounts::InsertLimitOrder {
            trader: trader.pubkey(),
            market,
            order,
            price_level,
            trader_balance,
            system_program: system_program::ID,
            better_level,
            worse_level,
        }
        .to_account_metas(None),
    );

    (order, price_level, instruction)
}

/// Builds a same-price FIFO append for a taker remainder without submitting a
/// separate transaction.
fn build_atomic_remainder_append_instruction(
    svm: &LiteSVM,
    trader: &Keypair,
    market: Pubkey,
    side: outcomia::state::OrderSide,
    price: u64,
    quantity: u64,
    previous_order: Pubkey,
) -> (Pubkey, Instruction) {
    let market_state = load_market(svm, market);
    let order = Pubkey::find_program_address(
        &[
            outcomia::constants::ORDER_SEED,
            market.as_ref(),
            market_state.next_order_id.to_le_bytes().as_ref(),
        ],
        &outcomia::id(),
    )
    .0;
    let price_level = outcomia::derive_price_level_pda(&outcomia::id(), &market, side, price).0;
    let trader_balance =
        outcomia::derive_trader_balance_pda(&outcomia::id(), &market, &trader.pubkey()).0;

    let instruction = Instruction::new_with_bytes(
        outcomia::id(),
        &outcomia::instruction::AppendLimitOrder {
            side,
            price,
            quantity,
        }
        .data(),
        outcomia::accounts::AppendLimitOrder {
            trader: trader.pubkey(),
            market,
            order,
            price_level,
            previous_order,
            trader_balance,
            system_program: system_program::ID,
        }
        .to_account_metas(None),
    );

    (order, instruction)
}

/// Sends a caller-ordered instruction sequence under one Solana transaction.
/// LiteSVM preserves the runtime's all-or-nothing rollback semantics.
fn send_atomic_order_flow(
    svm: &mut LiteSVM,
    signer: &Keypair,
    instructions: &[Instruction],
) -> litesvm::types::TransactionResult {
    let message = Message::new_with_blockhash(
        instructions,
        Some(&signer.pubkey()),
        &svm.latest_blockhash(),
    );
    let transaction =
        VersionedTransaction::try_new(VersionedMessage::Legacy(message), &[signer]).unwrap();

    svm.send_transaction(transaction)
}

#[test]
fn full_match_then_new_level_remainder_posts_atomically() {
    let ActiveMarketFixture {
        mut svm,
        payer: maker,
        market,
        ..
    } = setup_active_market(6, 1_000_000, 1_000_000);
    let limit_price = 30_000_000;
    let taker_quantity = 8_000_000;
    let remainder_quantity = 3_000_000;

    let (maker_order, maker_result) = send_insert_limit_order(
        &mut svm,
        &maker,
        market,
        outcomia::state::OrderSide::Ask,
        MATCH_PRICE,
        MATCH_MAKER_QUANTITY,
        None,
        None,
    );
    assert!(
        maker_result.is_ok(),
        "maker placement failed: {maker_result:?}"
    );
    let maker_level = load_order(&svm, maker_order).price_level;

    let taker = Keypair::new();
    svm.airdrop(&taker.pubkey(), 1_000_000_000).unwrap();
    set_trader_balance(
        &mut svm,
        market,
        maker.pubkey(),
        0,
        MATCH_MAKER_QUANTITY,
        0,
        0,
    );
    set_trader_balance(&mut svm, market, taker.pubkey(), 0, 0, 300_000_000, 0);
    back_market_claims(&mut svm, market, &[maker.pubkey(), taker.pubkey()]);
    assert_market_asset_conservation(&svm, market, &[maker.pubkey(), taker.pubkey()]);

    let match_instruction = build_atomic_match_instruction(
        &svm,
        &taker,
        market,
        BatchMatchStep {
            maker_order,
            taker_side: outcomia::state::OrderSide::Bid,
            limit_price,
            quantity: taker_quantity,
            next_order: None,
            worse_level: None,
            level_rent_recipient: Some(maker.pubkey()),
        },
    );
    let (remainder_order, remainder_level, insert_instruction) =
        build_atomic_remainder_insert_instruction(
            &svm,
            &taker,
            market,
            outcomia::state::OrderSide::Bid,
            limit_price,
            remainder_quantity,
            None,
            None,
        );

    let result = send_atomic_order_flow(&mut svm, &taker, &[match_instruction, insert_instruction]);
    assert!(result.is_ok(), "atomic match and insert failed: {result:?}");

    let market_state = load_market(&svm, market);
    let maker_state = load_order(&svm, maker_order);
    let remainder = load_order(&svm, remainder_order);
    let level = load_price_level(&svm, remainder_level);
    let maker_balance = load_trader_balance(&svm, market, maker.pubkey());
    let taker_balance = load_trader_balance(&svm, market, taker.pubkey());

    assert_eq!(maker_state.status, outcomia::state::OrderStatus::Filled);
    assert!(svm.get_account(&maker_level).is_none());
    assert_eq!(remainder.status, outcomia::state::OrderStatus::Open);
    assert_eq!(remainder.side, outcomia::state::OrderSide::Bid);
    assert_eq!(remainder.price, limit_price);
    assert_eq!(remainder.remaining_quantity, remainder_quantity);
    assert_eq!(remainder.locked_collateral, 90_000_000);
    assert_eq!(level.first_order, Some(remainder_order));
    assert_eq!(level.last_order, Some(remainder_order));
    assert_eq!(level.total_remaining_quantity, remainder_quantity);
    assert_eq!(level.order_count, 1);
    assert_eq!(market_state.best_ask, None);
    assert_eq!(market_state.best_bid, Some(limit_price));
    assert_eq!(market_state.open_order_count, 1);
    assert_eq!(market_state.next_order_id, 3);
    assert_eq!(maker_balance.base_locked, 0);
    assert_eq!(maker_balance.quote_free, 125_000_000);
    assert_eq!(taker_balance.base_free, MATCH_MAKER_QUANTITY);
    assert_eq!(taker_balance.quote_free, 85_000_000);
    assert_eq!(taker_balance.quote_locked, 90_000_000);
    assert_market_asset_conservation(&svm, market, &[maker.pubkey(), taker.pubkey()]);
}

#[test]
fn full_match_then_existing_level_remainder_appends_atomically() {
    let ActiveMarketFixture {
        mut svm,
        payer: resting_bid_owner,
        market,
        ..
    } = setup_active_market(6, 1_000_000, 1_000_000);
    let limit_price = 30_000_000;
    let existing_quantity = 2_000_000;
    let remainder_quantity = 3_000_000;

    let (existing_bid, bid_result) = send_insert_limit_order(
        &mut svm,
        &resting_bid_owner,
        market,
        outcomia::state::OrderSide::Bid,
        limit_price,
        existing_quantity,
        None,
        None,
    );
    assert!(bid_result.is_ok(), "existing bid failed: {bid_result:?}");
    let bid_level = load_order(&svm, existing_bid).price_level;

    let ask_maker = Keypair::new();
    svm.airdrop(&ask_maker.pubkey(), 1_000_000_000).unwrap();
    let (maker_order, maker_result) = send_insert_limit_order(
        &mut svm,
        &ask_maker,
        market,
        outcomia::state::OrderSide::Ask,
        MATCH_PRICE,
        MATCH_MAKER_QUANTITY,
        None,
        None,
    );
    assert!(maker_result.is_ok(), "ask maker failed: {maker_result:?}");

    let taker = Keypair::new();
    svm.airdrop(&taker.pubkey(), 1_000_000_000).unwrap();
    set_trader_balance(
        &mut svm,
        market,
        resting_bid_owner.pubkey(),
        0,
        0,
        0,
        60_000_000,
    );
    set_trader_balance(
        &mut svm,
        market,
        ask_maker.pubkey(),
        0,
        MATCH_MAKER_QUANTITY,
        0,
        0,
    );
    set_trader_balance(&mut svm, market, taker.pubkey(), 0, 0, 300_000_000, 0);
    back_market_claims(
        &mut svm,
        market,
        &[
            resting_bid_owner.pubkey(),
            ask_maker.pubkey(),
            taker.pubkey(),
        ],
    );
    assert_market_asset_conservation(
        &svm,
        market,
        &[
            resting_bid_owner.pubkey(),
            ask_maker.pubkey(),
            taker.pubkey(),
        ],
    );

    let match_instruction = build_atomic_match_instruction(
        &svm,
        &taker,
        market,
        BatchMatchStep {
            maker_order,
            taker_side: outcomia::state::OrderSide::Bid,
            limit_price,
            quantity: 8_000_000,
            next_order: None,
            worse_level: None,
            level_rent_recipient: Some(ask_maker.pubkey()),
        },
    );
    let (remainder_order, append_instruction) = build_atomic_remainder_append_instruction(
        &svm,
        &taker,
        market,
        outcomia::state::OrderSide::Bid,
        limit_price,
        remainder_quantity,
        existing_bid,
    );

    let result = send_atomic_order_flow(&mut svm, &taker, &[match_instruction, append_instruction]);
    assert!(result.is_ok(), "atomic match and append failed: {result:?}");

    let market_state = load_market(&svm, market);
    let existing = load_order(&svm, existing_bid);
    let remainder = load_order(&svm, remainder_order);
    let level = load_price_level(&svm, bid_level);
    let taker_balance = load_trader_balance(&svm, market, taker.pubkey());

    assert_eq!(existing.next_order, Some(remainder_order));
    assert_eq!(remainder.previous_order, Some(existing_bid));
    assert_eq!(remainder.next_order, None);
    assert_eq!(remainder.remaining_quantity, remainder_quantity);
    assert_eq!(remainder.locked_collateral, 90_000_000);
    assert_eq!(level.first_order, Some(existing_bid));
    assert_eq!(level.last_order, Some(remainder_order));
    assert_eq!(level.order_count, 2);
    assert_eq!(level.total_remaining_quantity, 5_000_000);
    assert_eq!(market_state.best_ask, None);
    assert_eq!(market_state.best_bid, Some(limit_price));
    assert_eq!(market_state.open_order_count, 2);
    assert_eq!(market_state.next_order_id, 4);
    assert_eq!(taker_balance.base_free, MATCH_MAKER_QUANTITY);
    assert_eq!(taker_balance.quote_free, 85_000_000);
    assert_eq!(taker_balance.quote_locked, 90_000_000);
    assert_market_asset_conservation(
        &svm,
        market,
        &[
            resting_bid_owner.pubkey(),
            ask_maker.pubkey(),
            taker.pubkey(),
        ],
    );
}

#[test]
fn failed_remainder_placement_rolls_back_preceding_match() {
    let ActiveMarketFixture {
        mut svm,
        payer: maker,
        market,
        ..
    } = setup_active_market(6, 1_000_000, 1_000_000);
    let invalid_remainder_price = 30_000_001;

    let (maker_order, maker_result) = send_insert_limit_order(
        &mut svm,
        &maker,
        market,
        outcomia::state::OrderSide::Ask,
        MATCH_PRICE,
        MATCH_MAKER_QUANTITY,
        None,
        None,
    );
    assert!(maker_result.is_ok());
    let maker_level = load_order(&svm, maker_order).price_level;

    let taker = Keypair::new();
    svm.airdrop(&taker.pubkey(), 1_000_000_000).unwrap();
    let maker_balance = set_trader_balance(
        &mut svm,
        market,
        maker.pubkey(),
        0,
        MATCH_MAKER_QUANTITY,
        0,
        0,
    );
    let taker_balance = set_trader_balance(&mut svm, market, taker.pubkey(), 0, 0, 300_000_000, 0);
    back_market_claims(&mut svm, market, &[maker.pubkey(), taker.pubkey()]);
    assert_market_asset_conservation(&svm, market, &[maker.pubkey(), taker.pubkey()]);

    let match_instruction = build_atomic_match_instruction(
        &svm,
        &taker,
        market,
        BatchMatchStep {
            maker_order,
            taker_side: outcomia::state::OrderSide::Bid,
            limit_price: invalid_remainder_price,
            quantity: 8_000_000,
            next_order: None,
            worse_level: None,
            level_rent_recipient: Some(maker.pubkey()),
        },
    );
    let (remainder_order, remainder_level, invalid_insert) =
        build_atomic_remainder_insert_instruction(
            &svm,
            &taker,
            market,
            outcomia::state::OrderSide::Bid,
            invalid_remainder_price,
            3_000_000,
            None,
            None,
        );

    let tracked = [
        market,
        maker_order,
        maker_level,
        maker_balance,
        taker_balance,
    ];
    let before = account_data_snapshot(&svm, &tracked);
    let result = send_atomic_order_flow(&mut svm, &taker, &[match_instruction, invalid_insert]);

    assert!(result.is_err(), "off-tick remainder unexpectedly succeeded");
    assert_eq!(account_data_snapshot(&svm, &tracked), before);
    assert!(svm.get_account(&remainder_order).is_none());
    assert!(svm.get_account(&remainder_level).is_none());
    assert_eq!(
        load_order(&svm, maker_order).status,
        outcomia::state::OrderStatus::Open
    );
    assert_eq!(load_market(&svm, market).best_ask, Some(MATCH_PRICE));
    assert_market_asset_conservation(&svm, market, &[maker.pubkey(), taker.pubkey()]);
}

#[test]
fn three_match_cap_leaves_fourth_crossing_maker_and_remainder_unposted() {
    let ActiveMarketFixture {
        mut svm,
        payer: maker,
        market,
        ..
    } = setup_active_market(6, 1_000_000, 1_000_000);
    let maker_quantity = 1_000_000;

    let (first_order, first_result) = send_insert_limit_order(
        &mut svm,
        &maker,
        market,
        outcomia::state::OrderSide::Ask,
        MATCH_PRICE,
        maker_quantity,
        None,
        None,
    );
    assert!(first_result.is_ok());
    let (second_order, second_result) = send_append_limit_order(
        &mut svm,
        &maker,
        market,
        outcomia::state::OrderSide::Ask,
        MATCH_PRICE,
        maker_quantity,
        first_order,
    );
    assert!(second_result.is_ok());
    let (third_order, third_result) = send_append_limit_order(
        &mut svm,
        &maker,
        market,
        outcomia::state::OrderSide::Ask,
        MATCH_PRICE,
        maker_quantity,
        second_order,
    );
    assert!(third_result.is_ok());
    let (fourth_order, fourth_result) = send_append_limit_order(
        &mut svm,
        &maker,
        market,
        outcomia::state::OrderSide::Ask,
        MATCH_PRICE,
        maker_quantity,
        third_order,
    );
    assert!(fourth_result.is_ok());

    let taker = Keypair::new();
    svm.airdrop(&taker.pubkey(), 1_000_000_000).unwrap();
    set_trader_balance(&mut svm, market, maker.pubkey(), 0, 4_000_000, 0, 0);
    set_trader_balance(&mut svm, market, taker.pubkey(), 0, 0, 200_000_000, 0);
    back_market_claims(&mut svm, market, &[maker.pubkey(), taker.pubkey()]);
    assert_market_asset_conservation(&svm, market, &[maker.pubkey(), taker.pubkey()]);

    let market_before = load_market(&svm, market);
    let unposted_order = Pubkey::find_program_address(
        &[
            outcomia::constants::ORDER_SEED,
            market.as_ref(),
            market_before.next_order_id.to_le_bytes().as_ref(),
        ],
        &outcomia::id(),
    )
    .0;
    let price_level = load_order(&svm, first_order).price_level;

    let result = send_match_limit_order_batch(
        &mut svm,
        &taker,
        market,
        &[
            BatchMatchStep {
                maker_order: first_order,
                taker_side: outcomia::state::OrderSide::Bid,
                limit_price: 30_000_000,
                quantity: 4_000_000,
                next_order: Some(second_order),
                worse_level: None,
                level_rent_recipient: None,
            },
            BatchMatchStep {
                maker_order: second_order,
                taker_side: outcomia::state::OrderSide::Bid,
                limit_price: 30_000_000,
                quantity: 3_000_000,
                next_order: Some(third_order),
                worse_level: None,
                level_rent_recipient: None,
            },
            BatchMatchStep {
                maker_order: third_order,
                taker_side: outcomia::state::OrderSide::Bid,
                limit_price: 30_000_000,
                quantity: 2_000_000,
                next_order: Some(fourth_order),
                worse_level: None,
                level_rent_recipient: None,
            },
        ],
    );
    assert!(result.is_ok(), "capped batch failed: {result:?}");

    let market_state = load_market(&svm, market);
    let fourth = load_order(&svm, fourth_order);
    let level = load_price_level(&svm, price_level);
    let maker_balance = load_trader_balance(&svm, market, maker.pubkey());
    let taker_balance = load_trader_balance(&svm, market, taker.pubkey());

    assert_eq!(
        load_order(&svm, first_order).status,
        outcomia::state::OrderStatus::Filled
    );
    assert_eq!(
        load_order(&svm, second_order).status,
        outcomia::state::OrderStatus::Filled
    );
    assert_eq!(
        load_order(&svm, third_order).status,
        outcomia::state::OrderStatus::Filled
    );
    assert_eq!(fourth.status, outcomia::state::OrderStatus::Open);
    assert_eq!(fourth.previous_order, None);
    assert_eq!(fourth.remaining_quantity, maker_quantity);
    assert_eq!(level.first_order, Some(fourth_order));
    assert_eq!(level.last_order, Some(fourth_order));
    assert_eq!(level.order_count, 1);
    assert_eq!(level.total_remaining_quantity, maker_quantity);
    assert_eq!(market_state.best_ask, Some(MATCH_PRICE));
    assert_eq!(market_state.best_bid, None);
    assert_eq!(market_state.open_order_count, 1);
    assert_eq!(market_state.next_order_id, market_before.next_order_id);
    assert!(svm.get_account(&unposted_order).is_none());
    assert_eq!(maker_balance.base_locked, maker_quantity);
    assert_eq!(maker_balance.quote_free, 75_000_000);
    assert_eq!(taker_balance.base_free, 3_000_000);
    assert_eq!(taker_balance.quote_free, 125_000_000);
    assert_market_asset_conservation(&svm, market, &[maker.pubkey(), taker.pubkey()]);
}
