//! Runs real P-256 approval transactions against both compiled SBF programs.

use anchor_lang::{
    prelude::{Clock, Pubkey},
    solana_program::{instruction::Instruction, program_pack::Pack, system_program},
    AccountDeserialize, AccountSerialize, InstructionData, ToAccountMetas,
};
use anchor_spl::token::spl_token::state::{Account as TokenState, AccountState, Mint};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use falcon_rust::falcon512;
use litesvm::LiteSVM;
use openssl::{
    bn::BigNumContext,
    ec::{EcGroup, EcKey, PointConversionForm},
    nid::Nid,
    pkey::Private,
};
use outcomia::{constants::*, state::*};
use outcomia_wallet::{setup_payload, wallet_seed, PasskeyApproval, Wallet};
use solana_account::Account;
use solana_keypair::Keypair;
use solana_message::{Message, VersionedMessage};
use solana_secp256r1_program::{new_secp256r1_instruction_with_signature, sign_message};
use solana_sha256_hasher::hash;
use solana_signer::Signer;
use solana_transaction::versioned::VersionedTransaction;

const IX_SYSVAR: Pubkey = solana_instructions_sysvar::ID;
const TOKEN: Pubkey = anchor_spl::token::ID;
const EXCHANGE: Pubkey = outcomia::ID;
const WALLET: Pubkey = outcomia_wallet::ID;

fn pda(program: &Pubkey, seeds: &[&[u8]]) -> (Pubkey, u8) {
    Pubkey::find_program_address(seeds, program)
}

fn instruction(
    program: Pubkey,
    accounts: impl ToAccountMetas,
    data: impl InstructionData,
) -> Instruction {
    Instruction::new_with_bytes(program, &data.data(), accounts.to_account_metas(None))
}

/// Fixture holds the fee payer, session key and authenticator separately.
struct Fixture {
    svm: LiteSVM,
    payer: Keypair,
    session: Keypair,
    authenticator: EcKey<Private>,
    public_key: [u8; 33],
    salt: [u8; 32],
    wallet: Pubkey,
    authority: Pubkey,
    mint: Pubkey,
    collateral: Pubkey,
    wallet_token: Pubkey,
    destination: Pubkey,
    vault: Pubkey,
    vault_authority: Pubkey,
}

impl Fixture {
    fn new() -> Self {
        let mut svm = LiteSVM::new();
        let artifacts =
            std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../target/deploy");
        svm.add_program_from_file(WALLET, artifacts.join("outcomia_wallet.so"))
            .unwrap();
        svm.add_program_from_file(EXCHANGE, artifacts.join("outcomia.so"))
            .unwrap();
        let payer = Keypair::new();
        svm.airdrop(&payer.pubkey(), 10_000_000_000).unwrap();
        let authenticator =
            EcKey::generate(&EcGroup::from_curve_name(Nid::X9_62_PRIME256V1).unwrap()).unwrap();
        let public_key: [u8; 33] = authenticator
            .public_key()
            .to_bytes(
                authenticator.group(),
                PointConversionForm::COMPRESSED,
                &mut BigNumContext::new().unwrap(),
            )
            .unwrap()
            .try_into()
            .unwrap();
        let salt = [37; 32];
        let wallet = pda(&WALLET, &[b"wallet", &wallet_seed(&salt, &public_key)]).0;
        let authority = pda(&WALLET, &[b"authority", wallet.as_ref()]).0;
        svm.airdrop(&authority, 2_000_000_000).unwrap();
        let mint = Pubkey::new_unique();
        let mut mint_data = vec![0; Mint::LEN];
        Mint::pack(
            Mint {
                mint_authority: Some(payer.pubkey()).into(),
                supply: 20_000_000,
                decimals: 6,
                is_initialized: true,
                freeze_authority: None.into(),
            },
            &mut mint_data,
        )
        .unwrap();
        store_account(&mut svm, mint, TOKEN, mint_data);
        let wallet_token = Pubkey::new_unique();
        let destination = Pubkey::new_unique();
        store_token(&mut svm, wallet_token, mint, authority, 20_000_000);
        store_token(&mut svm, destination, mint, payer.pubkey(), 0);
        Self {
            svm,
            payer,
            session: Keypair::new(),
            authenticator,
            public_key,
            salt,
            wallet,
            authority,
            mint,
            wallet_token,
            destination,
            collateral: pda(
                &EXCHANGE,
                &[ASSET_BALANCE_SEED, authority.as_ref(), mint.as_ref()],
            )
            .0,
            vault: pda(&EXCHANGE, &[ASSET_VAULT_SEED, mint.as_ref()]).0,
            vault_authority: pda(&EXCHANGE, &[ASSET_AUTHORITY_SEED, mint.as_ref()]).0,
        }
    }

    fn now(&self) -> i64 {
        self.svm.get_sysvar::<Clock>().unix_timestamp
    }

    fn submit(&mut self, instructions: &[Instruction], with_session: bool) {
        let result = self.run(instructions, with_session);
        assert!(result.is_ok(), "{result:#?}");
    }

    fn reject(&mut self, instructions: &[Instruction], with_session: bool, error: &str) {
        let failure = self
            .run(instructions, with_session)
            .expect_err("unexpected success");
        assert!(format!("{failure:?}").contains(error), "{failure:#?}");
    }

    fn run(
        &mut self,
        instructions: &[Instruction],
        with_session: bool,
    ) -> Result<litesvm::types::TransactionMetadata, Box<litesvm::types::FailedTransactionMetadata>>
    {
        self.svm.expire_blockhash();
        let message = Message::new_with_blockhash(
            instructions,
            Some(&self.payer.pubkey()),
            &self.svm.latest_blockhash(),
        );
        let mut signers = vec![&self.payer];
        if with_session {
            signers.push(&self.session);
        }
        let tx =
            VersionedTransaction::try_new(VersionedMessage::Legacy(message), &signers).unwrap();
        // LiteSVM bypasses the network, so explicitly check the legacy limit.
        let size = wincode::serialize(&tx).unwrap().len();
        assert!(size <= 1_232, "transaction is {size} bytes");
        self.svm.send_transaction(tx).map_err(Box::new)
    }

    /// Signs the exact byte sequence that a browser authenticator would sign.
    fn assertion(
        &self,
        nonce: u64,
        action: u8,
        payload: [u8; 32],
        origin: &str,
    ) -> (Instruction, PasskeyApproval) {
        let expires_at = self.now() + 60;
        let digest = outcomia_wallet::challenge(&self.wallet, nonce, expires_at, action, &payload);
        let client_data_json = format!(
            r#"{{"type":"webauthn.get","challenge":"{}","origin":"{origin}","crossOrigin":false}}"#,
            URL_SAFE_NO_PAD.encode(digest),
        )
        .into_bytes();
        let mut authenticator_data = [0; 37];
        authenticator_data[..32].copy_from_slice(hash(b"outcomia.xyz").as_ref());
        authenticator_data[32] = 0x05; // UP and UV, with no assertion extensions.
        let signed = [
            authenticator_data.as_slice(),
            hash(&client_data_json).as_ref(),
        ]
        .concat();
        let signature =
            sign_message(&signed, &self.authenticator.private_key_to_der().unwrap()).unwrap();
        (
            new_secp256r1_instruction_with_signature(&signed, &signature, &self.public_key),
            PasskeyApproval {
                expires_at,
                client_data_json,
                authenticator_data,
            },
        )
    }

    fn approve(&self, nonce: u64, action: u8, payload: [u8; 32]) -> (Instruction, PasskeyApproval) {
        self.assertion(nonce, action, payload, "https://outcomia.xyz")
    }

    fn enrollment(&self, proof: PasskeyApproval) -> Instruction {
        instruction(
            WALLET,
            outcomia_wallet::accounts::InitializeWallet {
                payer: self.payer.pubkey(),
                wallet: self.wallet,
                instructions: IX_SYSVAR,
                system_program: system_program::ID,
            },
            outcomia_wallet::instruction::InitializeWallet {
                salt: self.salt,
                key: self.public_key,
                approval: proof,
            },
        )
    }

    fn route(&self) -> outcomia_wallet::accounts::WalletRoute {
        outcomia_wallet::accounts::WalletRoute {
            wallet: self.wallet,
            authority: self.authority,
            outcomia_program: EXCHANGE,
        }
    }

    fn manage(&self) -> outcomia_wallet::accounts::ManageWallet {
        outcomia_wallet::accounts::ManageWallet {
            wallet: self.wallet,
            instructions: IX_SYSVAR,
        }
    }

    fn init_cash(&self) -> Instruction {
        instruction(
            EXCHANGE,
            outcomia::accounts::InitializeAssetBalance {
                owner: self.authority,
                mint: self.mint,
                asset_balance: self.collateral,
                vault_authority: self.vault_authority,
                asset_vault: self.vault,
                token_program: TOKEN,
                system_program: system_program::ID,
            },
            outcomia::instruction::InitializeAssetBalance {},
        )
    }

    fn deposit(&self) -> Instruction {
        instruction(
            EXCHANGE,
            outcomia::accounts::TransferAsset {
                owner: self.authority,
                mint: self.mint,
                asset_balance: self.collateral,
                wallet_token: self.wallet_token,
                vault_authority: self.vault_authority,
                asset_vault: self.vault,
                token_program: TOKEN,
            },
            outcomia::instruction::DepositAsset { amount: 10_000_000 },
        )
    }

    fn prepare(&mut self, nonce: u64, exchange: Instruction) {
        let payload = setup_payload(
            &exchange.data,
            exchange.accounts.iter().skip(1).map(|meta| &meta.pubkey),
        );
        let (verification, approval) =
            self.approve(nonce, outcomia_wallet::PREPARE_WALLET, payload);
        let mut setup = instruction(
            WALLET,
            outcomia_wallet::accounts::PrepareWallet {
                route: self.route(),
                instructions: IX_SYSVAR,
            },
            outcomia_wallet::instruction::PrepareWallet {
                data: exchange.data,
                approval,
            },
        );
        setup.accounts.extend(exchange.accounts.into_iter().skip(1));
        self.submit(&[verification, setup], false);
    }

    fn withdraw(&self, amount: u64, from_exchange: bool, approval: PasskeyApproval) -> Instruction {
        instruction(
            WALLET,
            outcomia_wallet::accounts::Withdraw {
                route: self.route(),
                asset_balance: self.collateral,
                mint: self.mint,
                wallet_token: self.wallet_token,
                destination: self.destination,
                vault_authority: self.vault_authority,
                asset_vault: self.vault,
                instructions: IX_SYSVAR,
                token_program: TOKEN,
            },
            outcomia_wallet::instruction::Withdraw {
                amount,
                from_exchange,
                approval,
            },
        )
    }

    fn wrap_trade(&self, core: Instruction) -> Instruction {
        let mut trade = instruction(
            WALLET,
            outcomia_wallet::accounts::ExecuteTrade {
                route: self.route(),
                session: self.session.pubkey(),
            },
            outcomia_wallet::instruction::ExecuteTrade { data: core.data },
        );
        trade.accounts.extend(core.accounts.into_iter().skip(1));
        trade
    }

    fn read<T: AccountDeserialize>(&self, address: Pubkey) -> T {
        T::try_deserialize(&mut self.svm.get_account(&address).unwrap().data.as_slice()).unwrap()
    }

    fn tokens(&self, key: Pubkey) -> u64 {
        TokenState::unpack(&self.svm.get_account(&key).unwrap().data)
            .unwrap()
            .amount
    }
}

fn store_account(svm: &mut LiteSVM, key: Pubkey, owner: Pubkey, data: Vec<u8>) {
    svm.set_account(
        key,
        Account {
            lamports: svm.minimum_balance_for_rent_exemption(data.len()),
            data,
            owner,
            executable: false,
            rent_epoch: 0,
        },
    )
    .unwrap();
}

fn store_token(svm: &mut LiteSVM, key: Pubkey, mint: Pubkey, owner: Pubkey, amount: u64) {
    let mut data = vec![0; TokenState::LEN];
    TokenState::pack(
        TokenState {
            mint,
            owner,
            amount,
            state: AccountState::Initialized,
            delegate: None.into(),
            is_native: None.into(),
            delegated_amount: 0,
            close_authority: None.into(),
        },
        &mut data,
    )
    .unwrap();
    store_account(svm, key, TOKEN, data);
}

fn store_exchange(svm: &mut LiteSVM, key: Pubkey, value: impl AccountSerialize) {
    let mut data = Vec::new();
    value.try_serialize(&mut data).unwrap();
    data.resize(data.len() + 1024, 0);
    store_account(svm, key, EXCHANGE, data);
}

/// Installs a public binary fixture. Placing the order itself uses real CPIs.
fn binary_book(f: &mut Fixture) -> (Pubkey, Pubkey, Pubkey) {
    let id = [91; 32];
    let (market, bump) = pda(&EXCHANGE, &[PREDICTION_MARKET_SEED, &id]);
    let admin = f.payer.pubkey();
    store_exchange(
        &mut f.svm,
        market,
        PredictionMarket {
            market_id: id,
            authority: admin,
            resolver: admin,
            fallback: None,
            collateral_mint: f.mint,
            collateral_vault: Pubkey::new_unique(),
            metadata: Pubkey::new_unique(),
            question_hash: [1; 32],
            rules_hash: [2; 32],
            rules_uri: "ar://rules".into(),
            close_ts: 10_000,
            earliest_resolution_ts: None,
            resolution_delay_seconds: 10,
            resolution_phase: PredictionResolutionPhase::Primary,
            status: PredictionStatus::Open,
            proposal: None,
            final_outcome: None,
            payout_per_contract: 1_000_000,
            price_tick: 10_000,
            yes_supply: 0,
            no_supply: 0,
            backing_reserve: 0,
            open_order_count: 0,
            bump,
        },
    );
    let position = pda(
        &EXCHANGE,
        &[
            PREDICTION_POSITION_SEED,
            market.as_ref(),
            f.authority.as_ref(),
        ],
    )
    .0;
    let (book, bump) = pda(&EXCHANGE, &[SHARED_BOOK_SEED, market.as_ref()]);
    store_exchange(
        &mut f.svm,
        book,
        SharedBook {
            market,
            authority: admin,
            kind: MarketKind::Prediction,
            base_mint: Pubkey::default(),
            quote_mint: f.mint,
            base_decimals: 0,
            quote_decimals: 6,
            price_tick: 10_000,
            quantity_lot: 1,
            payout_per_contract: 1_000_000,
            best_prices: [None; 4],
            next_order_id: 1,
            open_order_count: 0,
            accrued_quote_fees: 0,
            bump,
        },
    );
    (market, book, position)
}

#[test]
fn passkey_enrollment_requires_the_bound_origin_and_precompile() {
    let mut f = Fixture::new();
    let seed = wallet_seed(&f.salt, &f.public_key);
    let (verify, proof) = f.assertion(0, outcomia_wallet::ENROLL, seed, "https://wrong.example");
    f.reject(&[verify, f.enrollment(proof)], false, "InvalidAssertion");
    let (verify, proof) = f.approve(0, outcomia_wallet::ENROLL, seed);
    let enroll = f.enrollment(proof);
    f.reject(std::slice::from_ref(&enroll), false, "MissingPrecompile");
    assert!(f.svm.get_account(&f.wallet).is_none());
    f.submit(&[verify, enroll], false);
    assert_eq!(f.read::<Wallet>(f.wallet).nonce, 1);
}

fn first_bid(
    f: &Fixture,
    market: Pubkey,
    book: Pubkey,
    position: Pubkey,
) -> (Instruction, Pubkey, Pubkey) {
    let price = 400_000u64;
    let order = pda(
        &EXCHANGE,
        &[SHARED_ORDER_SEED, book.as_ref(), &1u64.to_le_bytes()],
    )
    .0;
    let level = pda(
        &EXCHANGE,
        &[
            SHARED_LEVEL_SEED,
            book.as_ref(),
            b"yes",
            b"bid",
            &price.to_le_bytes(),
        ],
    )
    .0;
    let trade = f.wrap_trade(instruction(
        EXCHANGE,
        outcomia::accounts::PlaceSharedOrder {
            owner: f.authority,
            market,
            book,
            base_balance: None,
            quote_balance: f.collateral,
            position: Some(position),
            order,
            price_level: level,
            tail: None,
            better_level: None,
            worse_level: None,
            system_program: system_program::ID,
        },
        outcomia::instruction::PlaceSharedOrder {
            outcome: SharedOutcome::Yes,
            side: OrderSide::Bid,
            price,
            quantity: 3,
            order_id: 1,
        },
    ));
    (trade, order, level)
}

/// A funded first trade uses one assertion for the deposit and session. The
/// temporary key can initialize a position without a second assertion.
#[test]
fn one_approval_funds_the_trading_balance_and_starts_the_session() {
    let mut f = Fixture::new();
    let (verify, approval) = f.approve(
        0,
        outcomia_wallet::ENROLL,
        wallet_seed(&f.salt, &f.public_key),
    );
    f.submit(&[verify, f.enrollment(approval)], false);
    let setup = [f.init_cash(), f.deposit()];
    let session = f.session.pubkey();
    let expires_at = f.now() + 600;
    let payload = outcomia_wallet::trade_funding_payload(
        &session,
        expires_at,
        setup
            .iter()
            .map(|ix| setup_payload(&ix.data, ix.accounts.iter().skip(1).map(|key| &key.pubkey))),
    );
    let (verify, approval) = f.approve(1, outcomia_wallet::FUND_AND_AUTHORIZE_TRADES, payload);
    let transaction = |f: &Fixture, funding: Vec<Vec<u8>>, expires_at| {
        let mut call = instruction(
            WALLET,
            outcomia_wallet::accounts::PrepareWallet {
                route: f.route(),
                instructions: IX_SYSVAR,
            },
            outcomia_wallet::instruction::FundAndAuthorizeTrades {
                session,
                expires_at,
                funding,
                approval: approval.clone(),
            },
        );
        call.accounts.extend(
            setup
                .iter()
                .flat_map(|ix| ix.accounts.iter().skip(1).cloned()),
        );
        call
    };
    let data: Vec<_> = setup.iter().map(|ix| ix.data.clone()).collect();
    let mut changed = data.clone();
    changed[1][8] ^= 1;
    f.reject(
        &[verify.clone(), transaction(&f, changed, expires_at)],
        false,
        "InvalidAssertion",
    );
    f.reject(
        &[
            verify.clone(),
            transaction(&f, data.clone(), expires_at + 1),
        ],
        false,
        "InvalidSession",
    );
    assert!(f.svm.get_account(&f.collateral).is_none());
    assert_eq!(f.tokens(f.wallet_token), 20_000_000);
    let approved = transaction(&f, data, expires_at);
    // The sponsored funding transaction may also include a rent transfer.
    let rent = anchor_lang::solana_program::system_instruction::transfer(
        &f.payer.pubkey(),
        &f.authority,
        1,
    );
    f.submit(&[rent, verify.clone(), approved.clone()], false);
    let wallet: Wallet = f.read(f.wallet);
    assert_eq!(wallet.nonce, 2);
    assert_eq!(wallet.session, session);
    assert_eq!(wallet.session_expires_at, expires_at);
    assert_eq!(f.read::<AssetBalance>(f.collateral).free, 10_000_000);
    assert_eq!(f.tokens(f.wallet_token), 10_000_000);
    f.reject(&[verify, approved], false, "InvalidAssertion");

    let init_position = |f: &Fixture, market, position| {
        f.wrap_trade(instruction(
            EXCHANGE,
            outcomia::accounts::InitializePredictionPosition {
                owner: f.authority,
                market,
                position,
                system_program: system_program::ID,
            },
            outcomia::instruction::InitializePredictionPosition {},
        ))
    };
    let (market, book, position) = binary_book(&mut f);
    let init = init_position(&f, market, position);
    f.submit(&[init.clone()], true);
    assert_eq!(f.read::<PredictionPosition>(position).owner, f.authority);
    let (bid, _, _) = first_bid(&f, market, book, position);
    f.submit(&[bid], true);
    let balance: AssetBalance = f.read(f.collateral);
    assert_eq!((balance.free, balance.locked), (8_800_000, 1_200_000));
    // The session cannot be used to move more collateral or withdraw it.
    f.reject(&[f.wrap_trade(f.deposit())], true, "OperationUnavailable");
    let mut clock = f.svm.get_sysvar::<Clock>();
    clock.unix_timestamp = expires_at;
    f.svm.set_sysvar(&clock);
    f.reject(&[init], true, "InvalidSession");
}

#[test]
fn session_places_binary_order_and_only_a_fresh_passkey_withdraws() {
    let mut f = Fixture::new();
    let (verify, approval) = f.approve(
        0,
        outcomia_wallet::ENROLL,
        wallet_seed(&f.salt, &f.public_key),
    );
    f.submit(&[verify, f.enrollment(approval)], false);
    f.prepare(1, f.init_cash());
    f.prepare(2, f.deposit());

    let (market, book, position) = binary_book(&mut f);
    let init_position = instruction(
        EXCHANGE,
        outcomia::accounts::InitializePredictionPosition {
            owner: f.authority,
            market,
            position,
            system_program: system_program::ID,
        },
        outcomia::instruction::InitializePredictionPosition {},
    );
    f.prepare(3, init_position);

    let (trade, order, level) = first_bid(&f, market, book, position);
    f.reject(std::slice::from_ref(&trade), true, "InvalidSession");
    let expires_at = f.now() + 300;
    let session = f.session.pubkey();
    let (verify, approval) = f.approve(
        4,
        outcomia_wallet::AUTHORIZE_TRADES,
        outcomia_wallet::session_payload(&session, expires_at),
    );
    let authorize = instruction(
        WALLET,
        f.manage(),
        outcomia_wallet::instruction::AuthorizeTrades {
            session,
            expires_at,
            approval,
        },
    );
    f.submit(&[verify, authorize], false);
    f.submit(&[trade], true);
    let balance = f.read::<AssetBalance>(f.collateral);
    assert_eq!((balance.free, balance.locked), (8_800_000, 1_200_000));

    let withdrawal_route = f.wrap_trade(instruction(
        EXCHANGE,
        outcomia::accounts::TransferAsset {
            owner: f.authority,
            mint: f.mint,
            asset_balance: f.collateral,
            wallet_token: f.wallet_token,
            vault_authority: f.vault_authority,
            asset_vault: f.vault,
            token_program: TOKEN,
        },
        outcomia::instruction::WithdrawAsset { amount: 1_000_000 },
    ));
    f.reject(&[withdrawal_route], true, "OperationUnavailable");

    let payload =
        outcomia_wallet::withdrawal_payload(&f.mint, &f.destination, &f.payer.pubkey(), 2_000_000);
    let (verify, approval) = f.approve(5, outcomia_wallet::WITHDRAW, payload);
    f.reject(
        &[
            verify.clone(),
            f.withdraw(3_000_000, true, approval.clone()),
        ],
        false,
        "InvalidAssertion",
    );
    let withdraw = f.withdraw(2_000_000, true, approval);
    f.submit(&[verify.clone(), withdraw.clone()], false);
    f.reject(&[verify, withdraw], false, "InvalidAssertion");
    assert_eq!(f.tokens(f.destination), 2_000_000);
    assert_eq!(f.tokens(f.wallet_token), 10_000_000);
    assert_eq!(f.read::<AssetBalance>(f.collateral).free, 6_800_000);

    let cancel = f.wrap_trade(instruction(
        EXCHANGE,
        outcomia::accounts::CancelSharedOrder {
            owner: f.authority,
            book,
            base_balance: None,
            quote_balance: f.collateral,
            position: Some(position),
            order,
            price_level: level,
            previous_order: None,
            next_order: None,
            better_level: None,
            worse_level: None,
            level_rent_recipient: Some(f.authority),
        },
        outcomia::instruction::CancelSharedOrder {},
    ));
    let mut clock: Clock = f.svm.get_sysvar();
    clock.unix_timestamp = expires_at;
    f.svm.set_sysvar(&clock);
    f.reject(std::slice::from_ref(&cancel), true, "InvalidSession");
    // Reauthorize with a new expiry, then cancel a real order and revoke.
    let next_expiry = expires_at + 300;
    let (verify, approval) = f.approve(
        6,
        outcomia_wallet::AUTHORIZE_TRADES,
        outcomia_wallet::session_payload(&session, next_expiry),
    );
    f.submit(
        &[
            verify,
            instruction(
                WALLET,
                f.manage(),
                outcomia_wallet::instruction::AuthorizeTrades {
                    session,
                    expires_at: next_expiry,
                    approval,
                },
            ),
        ],
        false,
    );
    f.submit(std::slice::from_ref(&cancel), true);
    let (verify, approval) = f.approve(7, outcomia_wallet::REVOKE_TRADES, [0; 32]);
    f.submit(
        &[
            verify,
            instruction(
                WALLET,
                f.manage(),
                outcomia_wallet::instruction::RevokeTrades { approval },
            ),
        ],
        false,
    );
    f.reject(&[cancel], true, "InvalidSession");
    assert_eq!(f.read::<AssetBalance>(f.collateral).locked, 0);
}

/// Uses an independent Rust Falcon signer for the exact staged digest.
struct FalconSigner {
    wire: [u8; outcomia_wallet::FALCON_KEY_BYTES],
    secret: falcon512::SecretKey,
    address: Pubkey,
}
impl FalconSigner {
    fn new() -> Self {
        let seed = Keypair::new().pubkey().to_bytes();
        let (secret, public) = falcon512::keygen(seed);
        let wire: [u8; outcomia_wallet::FALCON_KEY_BYTES] = public.to_bytes().try_into().unwrap();
        Self {
            wire,
            secret,
            address: pda(&WALLET, &[b"falcon-key", hash(&wire).as_ref()]).0,
        }
    }

    fn register(&self, f: &Fixture) -> Instruction {
        instruction(
            WALLET,
            outcomia_wallet::accounts::RegisterFalconKey {
                payer: f.payer.pubkey(),
                key: self.address,
                system_program: system_program::ID,
            },
            outcomia_wallet::instruction::RegisterFalconKey {
                digest: hash(&self.wire).to_bytes(),
                wire: self.wire,
            },
        )
    }

    fn stage(
        &self,
        f: &Fixture,
        nonce: u64,
        action: u8,
        payload: [u8; 32],
        expires_at: i64,
    ) -> Instruction {
        let challenge = outcomia_wallet::challenge(&f.wallet, nonce, expires_at, action, &payload);
        let message = outcomia_wallet::falcon_message(&self.address, &challenge);
        let mut signature: [u8; outcomia_wallet::FALCON_SIGNATURE_BYTES] =
            falcon512::sign(&message, &self.secret)
                .to_bytes()
                .try_into()
                .unwrap();
        // The reference serializes its compression selector in a different
        // header. The nonce and compressed payload use the same wire encoding.
        assert_eq!(signature[0], 0x59);
        signature[0] = 0x39;
        instruction(
            WALLET,
            outcomia_wallet::accounts::StageFalconApproval {
                wallet: f.wallet,
                key: self.address,
            },
            outcomia_wallet::instruction::StageFalconApproval {
                action,
                payload,
                expires_at,
                signature,
            },
        )
    }
}

/// Requests enough compute for the Falcon verifier and the staging instruction.
fn falcon_budget() -> Instruction {
    const LIMIT: u32 = 1_000_000;
    // Compute Budget SetComputeUnitLimit uses discriminator 2 and a u32 limit.
    Instruction::new_with_bytes(
        anchor_lang::prelude::pubkey!("ComputeBudget111111111111111111111111111111"),
        &[&[2][..], &LIMIT.to_le_bytes()].concat(),
        vec![],
    )
}

#[test]
fn falcon_wallet_requires_both_approvals_for_each_sensitive_action() {
    let mut f = Fixture::new();
    let (verify, approval) = f.approve(
        0,
        outcomia_wallet::ENROLL,
        wallet_seed(&f.salt, &f.public_key),
    );
    f.submit(&[verify, f.enrollment(approval)], false);

    let signer = FalconSigner::new();
    let unrelated = FalconSigner::new();
    f.submit(&[signer.register(&f)], false);
    f.submit(&[unrelated.register(&f)], false);
    let key = signer.address;
    let (verify, approval) = f.approve(1, outcomia_wallet::SELECT_FALCON, key.to_bytes());
    f.submit(
        &[
            verify,
            instruction(
                WALLET,
                outcomia_wallet::accounts::SelectFalconKey {
                    manage: f.manage(),
                    key,
                },
                outcomia_wallet::instruction::SelectFalconKey { approval },
            ),
        ],
        false,
    );

    let (verify, approval) = f.approve(2, outcomia_wallet::ENABLE_FALCON, key.to_bytes());
    let enable = instruction(
        WALLET,
        f.manage(),
        outcomia_wallet::instruction::EnableFalcon {
            key,
            approval: approval.clone(),
        },
    );
    f.reject(
        &[verify.clone(), enable.clone()],
        false,
        "MissingFalconApproval",
    );
    let injected = unrelated.stage(
        &f,
        2,
        outcomia_wallet::ENABLE_FALCON,
        unrelated.address.to_bytes(),
        approval.expires_at,
    );
    f.reject(&[falcon_budget(), injected], false, "InvalidFalconKey");
    let proof = signer.stage(
        &f,
        2,
        outcomia_wallet::ENABLE_FALCON,
        key.to_bytes(),
        approval.expires_at,
    );
    let mut tampered = proof.clone();
    // The last 666 bytes are the signature. Modifying its header must fail.
    let sig_offset = tampered.data.len() - outcomia_wallet::FALCON_SIGNATURE_BYTES;
    tampered.data[sig_offset] ^= 1;
    f.reject(&[falcon_budget(), tampered], false, "InvalidFalconProof");
    let metrics = f
        .run(&[falcon_budget(), proof], false)
        .expect("Falcon SBF proof");
    assert!(metrics.compute_units_consumed < 1_000_000, "{metrics:?}");
    println!("Falcon stage uses {} CU", metrics.compute_units_consumed);
    f.reject(std::slice::from_ref(&enable), false, "MissingPrecompile");
    f.submit(&[verify, enable], false);
    assert_eq!(f.read::<Wallet>(f.wallet).falcon_key, key);

    let session = f.session.pubkey();
    let expiry = f.now() + 480;
    let session_payload = outcomia_wallet::session_payload(&session, expiry);
    let (verify, approval) = f.approve(3, outcomia_wallet::AUTHORIZE_TRADES, session_payload);
    let authorize = instruction(
        WALLET,
        f.manage(),
        outcomia_wallet::instruction::AuthorizeTrades {
            session,
            expires_at: expiry,
            approval: approval.clone(),
        },
    );
    f.reject(
        &[verify.clone(), authorize.clone()],
        false,
        "MissingFalconApproval",
    );
    f.submit(
        &[
            falcon_budget(),
            signer.stage(
                &f,
                3,
                outcomia_wallet::AUTHORIZE_TRADES,
                session_payload,
                approval.expires_at,
            ),
        ],
        false,
    );
    f.submit(&[verify, authorize], false);
    assert_eq!(f.read::<Wallet>(f.wallet).session, session);

    let amount = 2_000_000;
    let payload =
        outcomia_wallet::withdrawal_payload(&f.mint, &f.destination, &f.payer.pubkey(), amount);
    let (verify, approval) = f.approve(4, outcomia_wallet::WITHDRAW_TOKENS, payload);
    let withdrawal = f.withdraw(amount, false, approval.clone());
    f.reject(
        &[verify.clone(), withdrawal.clone()],
        false,
        "MissingFalconApproval",
    );
    let wrong_action = signer.stage(
        &f,
        4,
        outcomia_wallet::WITHDRAW,
        payload,
        approval.expires_at,
    );
    f.submit(&[falcon_budget(), wrong_action], false);
    f.reject(
        &[verify.clone(), withdrawal.clone()],
        false,
        "MissingFalconApproval",
    );

    let correct = signer.stage(
        &f,
        4,
        outcomia_wallet::WITHDRAW_TOKENS,
        payload,
        approval.expires_at,
    );
    f.submit(&[falcon_budget(), correct.clone()], false);
    f.submit(&[verify, withdrawal], false);
    f.reject(&[falcon_budget(), correct], false, "InvalidFalconProof");
    assert_eq!(f.tokens(f.destination), amount);
}

#[test]
fn mobile_claim_credits_only_free_resolved_contracts() {
    let mut f = Fixture::new();
    let (verify, approval) = f.approve(
        0,
        outcomia_wallet::ENROLL,
        wallet_seed(&f.salt, &f.public_key),
    );
    f.submit(&[verify, f.enrollment(approval)], false);
    f.prepare(1, f.init_cash());
    f.prepare(2, f.deposit());

    let (market, _, position) = binary_book(&mut f);
    let (market_vault, _) = pda(&EXCHANGE, &[VAULT_SEED, market.as_ref(), f.mint.as_ref()]);
    let (market_authority, _) = pda(&EXCHANGE, &[VAULT_AUTHORITY_SEED, market.as_ref()]);
    let mut terms = f.read::<PredictionMarket>(market);
    terms.status = PredictionStatus::Resolved;
    terms.final_outcome = Some(PredictionResolution::Yes);
    terms.collateral_vault = market_vault;
    terms.yes_supply = 3;
    terms.no_supply = 3;
    terms.backing_reserve = 3_000_000;
    store_exchange(&mut f.svm, market, terms);
    store_token(
        &mut f.svm,
        market_vault,
        f.mint,
        market_authority,
        3_000_000,
    );
    let (_, bump) = pda(
        &EXCHANGE,
        &[
            PREDICTION_POSITION_SEED,
            market.as_ref(),
            f.authority.as_ref(),
        ],
    );
    store_exchange(
        &mut f.svm,
        position,
        PredictionPosition {
            market,
            owner: f.authority,
            collateral_free: 0,
            collateral_locked: 0,
            yes_free: 2,
            yes_locked: 1,
            no_free: 1,
            no_locked: 0,
            bump,
        },
    );

    let exchange = instruction(
        EXCHANGE,
        outcomia::accounts::SharedPredictionCustody {
            owner: f.authority,
            market,
            position,
            mint: f.mint,
            asset_balance: f.collateral,
            asset_authority: f.vault_authority,
            asset_vault: f.vault,
            market_authority,
            market_vault,
            token_program: TOKEN,
        },
        outcomia::instruction::RedeemPrediction { yes: 2, no: 1 },
    );
    let payload = setup_payload(
        &exchange.data,
        exchange.accounts.iter().skip(1).map(|meta| &meta.pubkey),
    );
    let (verify, approval) = f.approve(3, outcomia_wallet::PREPARE_WALLET, payload);
    let mut redeem = instruction(
        WALLET,
        outcomia_wallet::accounts::PrepareWallet {
            route: f.route(),
            instructions: IX_SYSVAR,
        },
        outcomia_wallet::instruction::PrepareWallet {
            data: exchange.data,
            approval,
        },
    );
    redeem
        .accounts
        .extend(exchange.accounts.into_iter().skip(1));

    let mut changed = redeem.clone();
    // After the 8-byte discriminator and 4-byte Vec length, the CPI starts
    // with its own discriminator followed by the little-endian YES quantity.
    changed.data[8 + 4 + 8] = 3;
    f.reject(&[verify.clone(), changed], false, "InvalidAssertion");
    f.submit(&[verify.clone(), redeem.clone()], false);
    let claims = f.read::<PredictionPosition>(position);
    assert_eq!(
        (claims.yes_free, claims.yes_locked, claims.no_free),
        (0, 1, 0)
    );
    assert_eq!(f.read::<AssetBalance>(f.collateral).free, 12_000_000);
    assert_eq!(f.tokens(market_vault), 1_000_000);
    f.reject(&[verify, redeem], false, "InvalidAssertion");
}
