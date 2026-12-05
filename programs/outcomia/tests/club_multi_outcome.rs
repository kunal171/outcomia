//! Multi-outcome club markets (#68, MC1): staging terms, creation, opening,
//! closing, the book and positions, and the public namespace staying apart.

#![allow(clippy::result_large_err)]

#[path = "support/club_fixture.rs"]
mod club_fixture;
use anchor_lang::AnchorSerialize;
use club_fixture::*;
use outcomia::instructions::multi_outcome_staging::MULTI_TERMS_SEED;

const ID: [u8; 32] = [7; 32];

fn club_multi_pda(id: &[u8; 32]) -> Pubkey {
    pda(&[CLUB_MULTI_OUTCOME_MARKET_SEED, id])
}
fn buffer_pda(authority: &Pubkey, id: &[u8; 32]) -> Pubkey {
    pda(&[MULTI_TERMS_SEED, authority.as_ref(), id])
}

fn terms(resolver: Pubkey) -> MultiOutcomeTerms {
    MultiOutcomeTerms {
        resolver,
        fallback: None,
        outcome_labels: vec!["Home".into(), "Draw".into(), "Away".into()],
        question_hash: [1; 32],
        rules_hash: [2; 32],
        rules_uri: format!("ar://{}", "a".repeat(43)),
        close_ts: NOW + 10_000,
        earliest_resolution_ts: None,
        resolution_delay_seconds: 10,
        payout_per_contract: 1_000_000,
        price_tick: 10_000,
        quantity_lot: 3,
    }
}
fn bytes(terms: &MultiOutcomeTerms) -> Vec<u8> {
    let mut out = Vec::new();
    terms.serialize(&mut out).unwrap();
    out
}
fn hash(bytes: &[u8]) -> [u8; 32] {
    solana_sha256_hasher::hash(bytes).to_bytes()
}

struct Clubs {
    f: Fixture,
    club: Pubkey,
}

impl Clubs {
    /// A funded private club; the owner is its admin.
    fn new() -> Self {
        let mut f = Fixture::new();
        f.configure();
        let club = f.create_club(1, ClubKind::Private);
        f.fund_usdc(club, 100_000_000);
        Self { f, club }
    }
    fn write(&self, signer: &Pubkey, offset: u32, chunk: Vec<u8>) -> Instruction {
        ix(
            outcomia::accounts::WriteClubMultiOutcomeTerms {
                authority: *signer,
                club: self.club,
                member: member_pda(&self.club, signer),
                buffer: buffer_pda(signer, &ID),
                system_program: system_program::ID,
            },
            outcomia::instruction::WriteClubMultiOutcomeTerms {
                market_id: ID,
                offset,
                bytes: chunk,
            },
        )
    }
    fn create(&self, creator: &Pubkey, terms_hash: [u8; 32]) -> Instruction {
        let market = club_multi_pda(&ID);
        let mut ix = ix(
            outcomia::accounts::CreateClubMultiOutcomeMarket {
                creator: *creator,
                club: self.club,
                creator_member: member_pda(&self.club, creator),
                market,
                club_market: pda(&[CLUB_MARKET_SEED, market.as_ref()]),
                collateral_mint: self.f.mint,
                collateral: collateral_pda(&self.f.mint),
                vault_authority: pda(&[VAULT_AUTHORITY_SEED, market.as_ref()]),
                collateral_vault: pda(&[VAULT_SEED, market.as_ref(), self.f.mint.as_ref()]),
                market_metadata: pda(&[MARKET_METADATA_SEED, market.as_ref()]),
                club_rules: rules_pda(),
                price_update: None,
                token_program: anchor_spl::token::ID,
                system_program: system_program::ID,
            },
            outcomia::instruction::CreateClubMultiOutcomeMarket {
                market_id: ID,
                terms_hash,
                display_name: "Derby result".into(),
                access: ClubMarketAccess::MembersOnly,
            },
        );
        ix.accounts.push(
            anchor_lang::solana_program::instruction::AccountMeta::new_readonly(
                buffer_pda(creator, &ID),
                false,
            ),
        );
        ix
    }
    /// Stages `terms` as the owner and creates the market.
    fn staged(&mut self, terms: &MultiOutcomeTerms) -> Result<(), Vec<String>> {
        let owner = self.f.owner.insecure_clone();
        let data = bytes(terms);
        for (i, chunk) in data.chunks(600).enumerate() {
            let ix = self.write(&owner.pubkey(), (i * 600) as u32, chunk.to_vec());
            self.f.send(&owner, ix)?;
        }
        let ix = self.create(&owner.pubkey(), hash(&data));
        self.f.send(&owner, ix)
    }
    fn manage(&self, actor: &Pubkey) -> outcomia::accounts::ManageClubMultiOutcomeMarket {
        let market = club_multi_pda(&ID);
        outcomia::accounts::ManageClubMultiOutcomeMarket {
            actor: *actor,
            club_market: pda(&[CLUB_MARKET_SEED, market.as_ref()]),
            market,
            actor_member: member_pda(&self.club, actor),
        }
    }
    fn open(&self, actor: &Pubkey) -> Instruction {
        let market = club_multi_pda(&ID);
        ix(
            outcomia::accounts::OpenClubMultiOutcomeMarket {
                actor: *actor,
                club_market: pda(&[CLUB_MARKET_SEED, market.as_ref()]),
                market,
                actor_member: member_pda(&self.club, actor),
                club: self.club,
                club_rules: rules_pda(),
                price_update: None,
            },
            outcomia::instruction::OpenClubMultiOutcomeMarket {},
        )
    }
    fn market(&self) -> MultiOutcomeMarket {
        self.f.load(&club_multi_pda(&ID))
    }
}

#[test]
fn a_club_creates_opens_and_closes_a_multi_outcome_market() {
    let mut c = Clubs::new();
    let owner = c.f.owner.insecure_clone();
    let before = c.f.club(1).live_markets;
    c.staged(&terms(owner.pubkey())).unwrap();

    let market = c.market();
    assert_eq!(market.status, PredictionStatus::Draft);
    assert_eq!(market.authority, owner.pubkey());
    assert_eq!(market.terms.outcome_labels.len(), 3);
    assert_eq!(c.f.club(1).live_markets, before + 1, "counted as live");
    let key = club_multi_pda(&ID);
    let binding: ClubMarket = c.f.load(&pda(&[CLUB_MARKET_SEED, key.as_ref()]));
    assert_eq!(
        (
            binding.club,
            binding.market,
            binding.access,
            binding.creator
        ),
        (c.club, key, ClubMarketAccess::MembersOnly, owner.pubkey())
    );
    let metadata: MarketMetadata = c.f.load(&pda(&[MARKET_METADATA_SEED, key.as_ref()]));
    assert_eq!(
        metadata.quote_symbol, "USDC",
        "label from the collateral list"
    );
    assert_eq!(metadata.base_symbol, "OUTCOMES");

    c.f.ok(&owner, c.open(&owner.pubkey()));
    assert_eq!(c.market().status, PredictionStatus::Open);

    // The book, at the usual book seed under the club market.
    let book = pda(&[MULTI_OUTCOME_BOOK_SEED, key.as_ref()]);
    let manage = c.manage(&owner.pubkey());
    c.f.ok(
        &owner,
        ix(
            outcomia::accounts::InitializeClubMultiOutcomeBook {
                actor: owner.pubkey(),
                club_market: manage.club_market,
                market: key,
                actor_member: manage.actor_member,
                book,
                system_program: system_program::ID,
            },
            outcomia::instruction::InitializeClubMultiOutcomeBook {},
        ),
    );
    let stored: MultiOutcomeBook = c.f.load(&book);
    assert_eq!(
        (stored.market, stored.authority, stored.next_order_id),
        (key, owner.pubkey(), 1)
    );

    // Anyone may hold a position, so former members can always exit.
    let stranger = Keypair::new();
    c.f.svm.airdrop(&stranger.pubkey(), SOL).unwrap();
    let position = pda(&[
        MULTI_OUTCOME_POSITION_SEED,
        key.as_ref(),
        stranger.pubkey().as_ref(),
    ]);
    c.f.ok(
        &stranger,
        ix(
            outcomia::accounts::InitializeClubMultiOutcomePosition {
                owner: stranger.pubkey(),
                market: key,
                position,
                system_program: system_program::ID,
            },
            outcomia::instruction::InitializeClubMultiOutcomePosition {},
        ),
    );

    c.f.ok(
        &owner,
        ix(
            c.manage(&owner.pubkey()),
            outcomia::instruction::CloseClubMultiOutcomeTrading {},
        ),
    );
    assert_eq!(c.market().status, PredictionStatus::Frozen);
    c.f.fails(
        &owner,
        ix(
            c.manage(&owner.pubkey()),
            outcomia::instruction::CloseClubMultiOutcomeTrading {},
        ),
        "PredictionOrderUnavailable",
    );
}

#[test]
fn creation_checks_the_creator_the_terms_and_the_deposit() {
    let mut c = Clubs::new();
    let owner = c.f.owner.insecure_clone();

    // A wallet that isn't a member can't stage terms.
    let stranger = Keypair::new();
    c.f.svm.airdrop(&stranger.pubkey(), SOL).unwrap();
    let ix = c.write(&stranger.pubkey(), 0, vec![1]);
    c.f.fails(&stranger, ix, "AccountNotInitialized");

    // Terms must match the previewed hash.
    let good = terms(owner.pubkey());
    let data = bytes(&good);
    let ix = c.write(&owner.pubkey(), 0, data.clone());
    c.f.ok(&owner, ix);
    let ix = c.create(&owner.pubkey(), [9; 32]);
    c.f.fails(&owner, ix, "InvalidMultiOutcomeTerms");

    // Club markets have no fallback; club admins resolve.
    let mut with_fallback = good.clone();
    with_fallback.fallback = Some(PredictionFallback {
        resolver: Pubkey::new_unique(),
        available_ts: NOW + 20_000,
        deadline_ts: Some(NOW + 30_000),
    });
    assert!(c
        .staged(&with_fallback)
        .is_err_and(|logs| logs.iter().any(|l| l.contains("InvalidClubMarket"))));
    // The creator is the stored resolver.
    assert!(c
        .staged(&terms(Pubkey::new_unique()))
        .is_err_and(|logs| logs
            .iter()
            .any(|l| l.contains("PredictionCreatorMustResolve"))));

    // An unfunded club can't create markets.
    let mut unfunded = Clubs {
        club: Pubkey::default(),
        f: Fixture::new(),
    };
    unfunded.f.configure();
    unfunded.club = unfunded.f.create_club(1, ClubKind::Private);
    let owner2 = unfunded.f.owner.pubkey();
    assert!(unfunded
        .staged(&terms(owner2))
        .is_err_and(|logs| logs.iter().any(|l| l.contains("ClubDepositBelowMinimum"))));
    assert!(c
        .f
        .svm
        .get_account(&club_multi_pda(&ID))
        .is_none_or(|a| a.lamports == 0));
}

#[test]
fn public_multi_outcome_instructions_never_reach_a_club_market() {
    let mut c = Clubs::new();
    let owner = c.f.owner.insecure_clone();
    c.staged(&terms(owner.pubkey())).unwrap();
    let key = club_multi_pda(&ID);
    // Public open: the market's seed is checked.
    let public_open = ix(
        outcomia::accounts::ManageMultiOutcomeMarket {
            authority: owner.pubkey(),
            market: key,
            admin_record: pda(&[ADMIN_SEED, owner.pubkey().as_ref()]),
        },
        outcomia::instruction::OpenMultiOutcomeMarket {},
    );
    assert!(c.f.send(&owner, public_open).is_err());
    let public_position = ix(
        outcomia::accounts::InitializeMultiOutcomePosition {
            owner: owner.pubkey(),
            market: key,
            position: pda(&[
                MULTI_OUTCOME_POSITION_SEED,
                key.as_ref(),
                owner.pubkey().as_ref(),
            ]),
            system_program: system_program::ID,
        },
        outcomia::instruction::InitializeMultiOutcomePosition {},
    );
    c.f.fails(&owner, public_position, "ConstraintSeeds");
    assert_eq!(c.market().status, PredictionStatus::Draft);
}

// ---------------------------------------------------------------------------
// MC2: trading on club multi-outcome books.

use anchor_lang::solana_program::instruction::AccountMeta;

const BID: OrderSide = OrderSide::Bid;
const ASK: OrderSide = OrderSide::Ask;

fn outcome(i: u8) -> OutcomeId {
    OutcomeId::new(i, 3).unwrap()
}
fn key() -> Pubkey {
    club_multi_pda(&ID)
}
fn book() -> Pubkey {
    pda(&[MULTI_OUTCOME_BOOK_SEED, key().as_ref()])
}
fn cash(owner: &Pubkey, mint: &Pubkey) -> Pubkey {
    pda(&[ASSET_BALANCE_SEED, owner.as_ref(), mint.as_ref()])
}
fn position(owner: &Pubkey) -> Pubkey {
    pda(&[MULTI_OUTCOME_POSITION_SEED, key().as_ref(), owner.as_ref()])
}
fn order(id: u64) -> Pubkey {
    pda(&[MULTI_OUTCOME_ORDER_SEED, book().as_ref(), &id.to_le_bytes()])
}

impl Clubs {
    /// An open market with a book, a 1% taker fee and a 50% club share.
    fn ready() -> Self {
        let mut c = Clubs::new();
        let owner = c.f.owner.insecure_clone();
        c.staged(&terms(owner.pubkey())).unwrap();
        c.f.ok(&owner, c.open(&owner.pubkey()));
        let manage = c.manage(&owner.pubkey());
        c.f.ok(
            &owner,
            ix(
                outcomia::accounts::InitializeClubMultiOutcomeBook {
                    actor: owner.pubkey(),
                    club_market: manage.club_market,
                    market: key(),
                    actor_member: manage.actor_member,
                    book: book(),
                    system_program: system_program::ID,
                },
                outcomia::instruction::InitializeClubMultiOutcomeBook {},
            ),
        );
        let (config, bump) = Pubkey::find_program_address(&[PROTOCOL_CONFIG_SEED], &outcomia::ID);
        let mut data = Vec::new();
        ProtocolConfig {
            super_admin: c.f.super_admin.pubkey(),
            taker_fee_bps: 100,
            bump,
        }
        .try_serialize(&mut data)
        .unwrap();
        c.f.store(config, data, outcomia::ID);
        let sa = c.f.super_admin.insecure_clone();
        c.f.ok(
            &sa,
            ix(
                outcomia::accounts::SetClubFeeShare {
                    super_admin: sa.pubkey(),
                    protocol_config: config,
                    club_fee_config: pda(&[CLUB_FEE_CONFIG_SEED]),
                    system_program: system_program::ID,
                },
                outcomia::instruction::SetClubFeeShare {
                    club_share_bps: 5_000,
                },
            ),
        );
        c
    }
    /// A wallet with 10 tokens of free cash and a position; a member if asked.
    fn trader(&mut self, member: bool) -> Keypair {
        let kp = Keypair::new();
        self.f.svm.airdrop(&kp.pubkey(), SOL).unwrap();
        if member {
            self.join(&kp.pubkey());
        }
        let mint = self.f.mint;
        let token = self.f.token_account(&kp.pubkey(), 10_000_000);
        let accounts = |kp: &Keypair| outcomia::accounts::InitializeAssetBalance {
            owner: kp.pubkey(),
            mint,
            asset_balance: cash(&kp.pubkey(), &mint),
            vault_authority: pda(&[ASSET_AUTHORITY_SEED, mint.as_ref()]),
            asset_vault: pda(&[ASSET_VAULT_SEED, mint.as_ref()]),
            token_program: anchor_spl::token::ID,
            system_program: system_program::ID,
        };
        self.f.ok(
            &kp,
            ix(
                accounts(&kp),
                outcomia::instruction::InitializeAssetBalance {},
            ),
        );
        self.f.ok(
            &kp,
            ix(
                outcomia::accounts::TransferAsset {
                    owner: kp.pubkey(),
                    mint,
                    asset_balance: cash(&kp.pubkey(), &mint),
                    wallet_token: token,
                    vault_authority: pda(&[ASSET_AUTHORITY_SEED, mint.as_ref()]),
                    asset_vault: pda(&[ASSET_VAULT_SEED, mint.as_ref()]),
                    token_program: anchor_spl::token::ID,
                },
                outcomia::instruction::DepositAsset { amount: 10_000_000 },
            ),
        );
        self.f.ok(
            &kp,
            ix(
                outcomia::accounts::InitializeClubMultiOutcomePosition {
                    owner: kp.pubkey(),
                    market: key(),
                    position: position(&kp.pubkey()),
                    system_program: system_program::ID,
                },
                outcomia::instruction::InitializeClubMultiOutcomePosition {},
            ),
        );
        kp
    }
    fn join(&mut self, wallet: &Pubkey) {
        let (address, bump) = Pubkey::find_program_address(
            &[CLUB_MEMBER_SEED, self.club.as_ref(), wallet.as_ref()],
            &outcomia::ID,
        );
        let mut data = Vec::new();
        ClubMember {
            club: self.club,
            wallet: *wallet,
            role: ClubRole::Member,
            joined_at: NOW,
            bump,
        }
        .try_serialize(&mut data)
        .unwrap();
        self.f.store(address, data, outcomia::ID);
    }
    fn leave(&mut self, wallet: &Pubkey) {
        let address = member_pda(&self.club, wallet);
        self.f.svm.set_account(address, Account::default()).unwrap();
    }
    fn member(&self, wallet: &Pubkey) -> Option<Pubkey> {
        self.f
            .svm
            .get_account(&member_pda(&self.club, wallet))
            .filter(|a| !a.data.is_empty())
            .map(|_| member_pda(&self.club, wallet))
    }
    fn next_id(&self) -> u64 {
        self.f.load::<MultiOutcomeBook>(&book()).next_order_id
    }
    fn place(&self, kp: &Pubkey, i: u8, side: OrderSide, price: u64, quantity: u64) -> Instruction {
        let id = self.next_id();
        ix(
            outcomia::accounts::PlaceClubMultiOutcomeOrder {
                owner: *kp,
                market: key(),
                club_market: pda(&[CLUB_MARKET_SEED, key().as_ref()]),
                owner_member: self.member(kp),
                book: book(),
                cash: cash(kp, &self.f.mint),
                position: position(kp),
                order: order(id),
                system_program: system_program::ID,
                previous: None,
                next: None,
            },
            outcomia::instruction::PlaceClubMultiOutcomeOrder {
                outcome: outcome(i),
                side,
                price,
                quantity,
                order_id: id,
            },
        )
    }
    fn cancel(&self, canceller: &Pubkey, id: u64) -> Instruction {
        let o: MultiOutcomeOrder = self.f.load(&order(id));
        ix(
            outcomia::accounts::CancelClubMultiOutcomeOrder {
                canceller: *canceller,
                market: key(),
                club_market: pda(&[CLUB_MARKET_SEED, key().as_ref()]),
                owner_member: member_pda(&self.club, &o.owner),
                book: book(),
                order: order(id),
                cash: cash(&o.owner, &self.f.mint),
                position: position(&o.owner),
                previous: None,
                next: None,
            },
            outcomia::instruction::CancelClubMultiOutcomeOrder {},
        )
    }
    fn take(
        &self,
        taker: &Pubkey,
        maker_id: u64,
        i: u8,
        side: OrderSide,
        limit: u64,
        quantity: u64,
    ) -> Instruction {
        let o: MultiOutcomeOrder = self.f.load(&order(maker_id));
        ix(
            outcomia::accounts::MatchClubMultiOutcomeOrder {
                taker: *taker,
                market: key(),
                club_market: pda(&[CLUB_MARKET_SEED, key().as_ref()]),
                club_fee_config: pda(&[CLUB_FEE_CONFIG_SEED]),
                taker_member: self.member(taker),
                maker_member: self.member(&o.owner),
                book: book(),
                protocol_config: pda(&[PROTOCOL_CONFIG_SEED]),
                maker_order: order(maker_id),
                maker_cash: cash(&o.owner, &self.f.mint),
                maker_position: position(&o.owner),
                taker_cash: cash(taker, &self.f.mint),
                taker_position: position(taker),
                next: None,
            },
            outcomia::instruction::MatchClubMultiOutcomeOrder {
                outcome: outcome(i),
                taker_side: side,
                limit_price: limit,
                quantity,
                expected_fee_bps: 100,
            },
        )
    }
    /// A full-set buy of outcome `i` against the given maker orders (one per
    /// other outcome, ascending), with members' records appended if `members`.
    fn full_set(
        &self,
        taker: &Pubkey,
        i: u8,
        limit: u64,
        quantity: u64,
        makers: &[u64],
        members: bool,
    ) -> Instruction {
        let mint = self.f.mint;
        let mut ix = ix(
            outcomia::accounts::MatchClubMultiOutcomeComplement {
                taker: *taker,
                market: key(),
                club_market: pda(&[CLUB_MARKET_SEED, key().as_ref()]),
                club_fee_config: pda(&[CLUB_FEE_CONFIG_SEED]),
                taker_member: self.member(taker),
                book: book(),
                protocol_config: pda(&[PROTOCOL_CONFIG_SEED]),
                taker_cash: cash(taker, &mint),
                taker_position: position(taker),
                mint,
                asset_authority: pda(&[ASSET_AUTHORITY_SEED, mint.as_ref()]),
                asset_vault: pda(&[ASSET_VAULT_SEED, mint.as_ref()]),
                market_authority: pda(&[VAULT_AUTHORITY_SEED, key().as_ref()]),
                market_vault: pda(&[VAULT_SEED, key().as_ref(), mint.as_ref()]),
                token_program: anchor_spl::token::ID,
            },
            outcomia::instruction::MatchClubMultiOutcomeComplement {
                outcome: outcome(i),
                taker_side: BID,
                limit_price: limit,
                quantity,
                expected_fee_bps: 100,
            },
        );
        let owners: Vec<Pubkey> = makers
            .iter()
            .map(|id| self.f.load::<MultiOutcomeOrder>(&order(*id)).owner)
            .collect();
        for (id, owner) in makers.iter().zip(&owners) {
            ix.accounts.push(AccountMeta::new(order(*id), false));
            ix.accounts
                .push(AccountMeta::new_readonly(outcomia::ID, false));
            ix.accounts
                .push(AccountMeta::new(cash(owner, &mint), false));
            ix.accounts.push(AccountMeta::new(position(owner), false));
        }
        if members {
            for owner in &owners {
                ix.accounts.push(AccountMeta::new_readonly(
                    member_pda(&self.club, owner),
                    false,
                ));
            }
        }
        ix
    }
    fn fees(&self) -> (u64, u64) {
        let book: MultiOutcomeBook = self.f.load(&book());
        let binding: ClubMarket = self.f.load(&pda(&[CLUB_MARKET_SEED, key().as_ref()]));
        (book.accrued_collateral_fees, binding.accrued_club_fees)
    }
    fn free(&self, owner: &Pubkey) -> u64 {
        self.f.load::<AssetBalance>(&cash(owner, &self.f.mint)).free
    }
}

#[test]
fn members_trade_full_sets_and_direct_fills_and_the_club_gets_its_fee_share() {
    let mut c = Clubs::ready();
    let (a, b, t) = (c.trader(true), c.trader(true), c.trader(true));
    let stranger = c.trader(false);

    // Only members place in a members-only market.
    let ix = c.place(&stranger.pubkey(), 1, BID, 300_000, 3);
    c.f.fails(&stranger, ix, "ClubMembershipRequired");

    // Bids on Draw and Away; T buys Home through the full set.
    let ix = c.place(&a.pubkey(), 1, BID, 300_000, 3);
    c.f.ok(&a, ix);
    let ix = c.place(&b.pubkey(), 2, BID, 300_000, 3);
    c.f.ok(&b, ix);
    // The members' records are required after the maker groups.
    let ix = c.full_set(&t.pubkey(), 0, 400_000, 3, &[1, 2], false);
    c.f.fails(&t, ix, "InvalidComplementMatch");
    let ix = c.full_set(&stranger.pubkey(), 0, 400_000, 3, &[1, 2], true);
    c.f.fails(&stranger, ix, "ClubMembershipRequired");
    let ix = c.full_set(&t.pubkey(), 0, 400_000, 3, &[1, 2], true);
    c.f.ok(&t, ix);
    let m = c.market();
    assert_eq!(&m.supplies[..3], &[3, 3, 3]);
    assert_eq!(m.backing_reserve, 3_000_000);
    let (book_fees, club_fees) = c.fees();
    assert!(
        club_fees > 0 && book_fees > 0,
        "fee split ({book_fees}, {club_fees})"
    );

    // A direct fill: A sells Draw to T.
    let before = c.fees();
    let ix = c.place(&a.pubkey(), 1, ASK, 500_000, 3);
    c.f.ok(&a, ix);
    let ask = c.next_id() - 1;
    let ix = c.take(&t.pubkey(), ask, 1, BID, 500_000, 3);
    c.f.ok(&t, ix);
    let after = c.fees();
    let total = (after.0 - before.0) + (after.1 - before.1);
    // 1% of 1.5 tokens, split half and half with the club.
    assert_eq!(total, 15_000);
    assert_eq!(after.1 - before.1, 7_500);
    let held: MultiOutcomePosition = c.f.load(&position(&t.pubkey()));
    assert_eq!((held.free[0], held.free[1]), (3, 3));

    // A member who leaves can no longer take.
    c.leave(&t.pubkey());
    let ix = c.place(&b.pubkey(), 2, ASK, 600_000, 3);
    c.f.ok(&b, ix);
    let ask = c.next_id() - 1;
    let ix = c.take(&t.pubkey(), ask, 2, BID, 600_000, 3);
    c.f.fails(&t, ix, "ClubMembershipRequired");
}

#[test]
fn a_departed_members_orders_can_be_cancelled_by_anyone_with_funds_to_the_owner() {
    let mut c = Clubs::ready();
    let (a, other) = (c.trader(true), c.trader(true));
    let ix = c.place(&a.pubkey(), 1, BID, 300_000, 3);
    c.f.ok(&a, ix);
    assert_eq!(c.free(&a.pubkey()), 10_000_000 - 900_000);
    // While A is a member only A can cancel.
    let ix = c.cancel(&other.pubkey(), 1);
    c.f.fails(&other, ix, "UnauthorizedSharedOrderOwner");
    c.leave(&a.pubkey());
    let ix = c.cancel(&other.pubkey(), 1);
    c.f.ok(&other, ix);
    assert_eq!(c.free(&a.pubkey()), 10_000_000, "the lock went back to A");
    assert_eq!(
        c.f.load::<MultiOutcomeOrder>(&order(1)).status,
        OrderStatus::Canceled
    );
    // The owner can always cancel their own order.
    let mut c = Clubs::ready();
    let a = c.trader(true);
    let ix = c.place(&a.pubkey(), 2, BID, 200_000, 3);
    c.f.ok(&a, ix);
    let ix = c.cancel(&a.pubkey(), 1);
    c.f.ok(&a, ix);
}

#[test]
fn a_maker_who_left_is_not_filled_through_a_full_set() {
    let mut c = Clubs::ready();
    let (a, b, t) = (c.trader(true), c.trader(true), c.trader(true));
    let ix = c.place(&a.pubkey(), 1, BID, 300_000, 3);
    c.f.ok(&a, ix);
    let ix = c.place(&b.pubkey(), 2, BID, 300_000, 3);
    c.f.ok(&b, ix);
    c.leave(&a.pubkey());
    let ix = c.full_set(&t.pubkey(), 0, 400_000, 3, &[1, 2], true);
    c.f.fails(&t, ix, "ClubMembershipRequired");
    assert_eq!(&c.market().supplies[..3], &[0, 0, 0]);
}

// ---------------------------------------------------------------------------
// MC3: complete sets and redemption.

impl Clubs {
    fn custody(&self, owner: &Pubkey) -> outcomia::accounts::ClubMultiOutcomeCustody {
        let mint = self.f.mint;
        outcomia::accounts::ClubMultiOutcomeCustody {
            owner: *owner,
            market: key(),
            club_market: pda(&[CLUB_MARKET_SEED, key().as_ref()]),
            member: self.member(owner),
            position: position(owner),
            mint,
            asset_balance: cash(owner, &mint),
            asset_authority: pda(&[ASSET_AUTHORITY_SEED, mint.as_ref()]),
            asset_vault: pda(&[ASSET_VAULT_SEED, mint.as_ref()]),
            market_authority: pda(&[VAULT_AUTHORITY_SEED, key().as_ref()]),
            market_vault: pda(&[VAULT_SEED, key().as_ref(), mint.as_ref()]),
            token_program: anchor_spl::token::ID,
        }
    }
    fn set(&self, owner: &Pubkey, quantity: u64, split: bool) -> Instruction {
        ix(
            self.custody(owner),
            outcomia::instruction::ClubMultiOutcomeCompleteSet { quantity, split },
        )
    }
    fn redeem(&self, owner: &Pubkey, quantities: [u64; 8]) -> Instruction {
        ix(
            self.custody(owner),
            outcomia::instruction::RedeemClubMultiOutcome { quantities },
        )
    }
    /// Writes a final result into the market (resolution itself is MC4).
    fn resolve(&mut self, result: MultiOutcomeResolution) {
        let mut m = self.market();
        m.status = PredictionStatus::Resolved;
        m.final_outcome = Some(result);
        let mut data = Vec::new();
        m.try_serialize(&mut data).unwrap();
        self.f.store(key(), data, outcomia::ID);
    }
}

#[test]
fn members_split_anyone_merges_and_redeems_including_former_members() {
    let mut c = Clubs::ready();
    let (a, b) = (c.trader(true), c.trader(true));
    let stranger = c.trader(false);
    let vault = pda(&[VAULT_SEED, key().as_ref(), c.f.mint.as_ref()]);

    // Splitting is an entry: members only.
    let ix = c.set(&stranger.pubkey(), 3, true);
    c.f.fails(&stranger, ix, "ClubMembershipRequired");
    let ix = c.set(&a.pubkey(), 6, true);
    c.f.ok(&a, ix);
    let ix = c.set(&b.pubkey(), 3, true);
    c.f.ok(&b, ix);
    assert_eq!(c.free(&a.pubkey()), 4_000_000);
    assert_eq!(c.f.token_amount(&vault), 9_000_000);
    assert_eq!(&c.market().supplies[..3], &[9, 9, 9]);

    // Merging is an exit: a member who left still merges.
    c.leave(&a.pubkey());
    let ix = c.set(&a.pubkey(), 3, false);
    c.f.ok(&a, ix);
    assert_eq!(c.free(&a.pubkey()), 7_000_000);
    assert_eq!(c.f.token_amount(&vault), 6_000_000);

    // Redemption never needs membership: Draw wins.
    c.resolve(MultiOutcomeResolution::Winner(outcome(1)));
    let ix = c.redeem(&a.pubkey(), [3, 3, 3, 0, 0, 0, 0, 0]);
    c.f.ok(&a, ix);
    assert_eq!(
        c.free(&a.pubkey()),
        10_000_000,
        "3 winning contracts paid 3 tokens"
    );
    let ix = c.redeem(&b.pubkey(), [3, 3, 3, 0, 0, 0, 0, 0]);
    c.f.ok(&b, ix);
    assert_eq!(c.f.token_amount(&vault), 0, "the reserve is fully paid out");
    // Nothing left to redeem.
    let ix = c.redeem(&b.pubkey(), [0, 3, 0, 0, 0, 0, 0, 0]);
    assert!(c.f.send(&b, ix).is_err());
}

#[test]
fn public_custody_never_reaches_a_club_market() {
    let mut c = Clubs::ready();
    let a = c.trader(true);
    let mint = c.f.mint;
    let public = ix(
        outcomia::accounts::MultiOutcomeCustody {
            owner: a.pubkey(),
            market: key(),
            position: position(&a.pubkey()),
            mint,
            asset_balance: cash(&a.pubkey(), &mint),
            asset_authority: pda(&[ASSET_AUTHORITY_SEED, mint.as_ref()]),
            asset_vault: pda(&[ASSET_VAULT_SEED, mint.as_ref()]),
            market_authority: pda(&[VAULT_AUTHORITY_SEED, key().as_ref()]),
            market_vault: pda(&[VAULT_SEED, key().as_ref(), mint.as_ref()]),
            token_program: anchor_spl::token::ID,
        },
        outcomia::instruction::MultiOutcomeCompleteSet {
            quantity: 3,
            split: true,
        },
    );
    c.f.fails(&a, public, "ConstraintSeeds");
}

// ---------------------------------------------------------------------------
// MC4: resolution, disputes, fees and settlement.

/// Club dispute window and ruling deadline used by these tests.
const WINDOW: u64 = 500;
const DEADLINE: u64 = 1_000;
/// Trading closes at NOW + 10,000; the review delay is 10 seconds.
const CLOSE: i64 = NOW + 10_000;

fn record() -> Pubkey {
    pda(&[MARKET_DISPUTE_SEED, key().as_ref()])
}
fn bond() -> Pubkey {
    pda(&[DISPUTE_BOND_SEED, key().as_ref()])
}
fn exit_pda(club: &Pubkey, wallet: &Pubkey) -> Pubkey {
    pda(&[CLUB_ADMIN_EXIT_SEED, club.as_ref(), wallet.as_ref()])
}
fn binding() -> Pubkey {
    pda(&[CLUB_MARKET_SEED, key().as_ref()])
}

impl Clubs {
    /// `ready()` plus dispute settings: 1-token bond, treasury `treasury`.
    fn disputable(treasury: &Pubkey) -> Self {
        let mut c = Clubs::ready();
        let sa = c.f.super_admin.insecure_clone();
        c.f.ok(
            &sa,
            ix(
                outcomia::accounts::SetDisputeConfig {
                    super_admin: sa.pubkey(),
                    protocol_config: pda(&[PROTOCOL_CONFIG_SEED]),
                    dispute_config: pda(&[DISPUTE_CONFIG_SEED]),
                    system_program: system_program::ID,
                },
                outcomia::instruction::SetDisputeConfig {
                    club_window_seconds: WINDOW,
                    regular_window_seconds: 100,
                    bond_tokens: 1,
                    ruling_deadline_seconds: DEADLINE,
                    treasury: *treasury,
                },
            ),
        );
        c
    }
    fn propose(
        &self,
        admin: &Pubkey,
        outcome: MultiOutcomeResolution,
        correction: bool,
    ) -> Instruction {
        ix(
            outcomia::accounts::ProposeClubMultiOutcome {
                admin: *admin,
                club_market: binding(),
                market: key(),
                admin_member: member_pda(&self.club, admin),
                dispute_config: pda(&[DISPUTE_CONFIG_SEED]),
                dispute: record(),
                system_program: system_program::ID,
            },
            outcomia::instruction::ProposeClubMultiOutcome {
                outcome,
                evidence_uri: format!("ar://{}", "e".repeat(43)),
                evidence_hash: [5; 32],
                correction,
            },
        )
    }
    fn finalize(&self) -> Instruction {
        ix(
            outcomia::accounts::AdvanceClubMultiOutcome {
                market: key(),
                dispute: record(),
            },
            outcomia::instruction::AdvanceClubMultiOutcome { action: 2 },
        )
    }
    /// The owner (club admin) proposes Draw when trading closes.
    fn proposed(&mut self) {
        self.f.set_clock(CLOSE);
        let owner = self.f.owner.insecure_clone();
        let ix = self.propose(
            &owner.pubkey(),
            MultiOutcomeResolution::Winner(outcome(1)),
            false,
        );
        self.f.ok(&owner, ix);
    }
    fn open_dispute(&self, disputer: &Pubkey, token: Pubkey, club: Option<Pubkey>) -> Instruction {
        ix(
            outcomia::accounts::OpenMultiOutcomeDispute {
                disputer: *disputer,
                market: key(),
                dispute: record(),
                position: position(disputer),
                dispute_config: pda(&[DISPUTE_CONFIG_SEED]),
                mint: self.f.mint,
                disputer_token: token,
                bond_vault: bond(),
                club_market: binding(),
                club,
                token_program: anchor_spl::token::ID,
                system_program: system_program::ID,
            },
            outcomia::instruction::OpenMultiOutcomeDispute {},
        )
    }
    /// A protocol admin, optionally also an admin of the test club.
    fn protocol_admin(&mut self, club_admin: bool) -> Keypair {
        let admin = Keypair::new();
        self.f.svm.airdrop(&admin.pubkey(), SOL).unwrap();
        let (address, bump) =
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
        self.f.store(address, data, outcomia::ID);
        if club_admin {
            self.join(&admin.pubkey());
            let address = member_pda(&self.club, &admin.pubkey());
            let mut member: ClubMember = self.f.load(&address);
            member.role = ClubRole::Admin;
            let mut data = Vec::new();
            member.try_serialize(&mut data).unwrap();
            self.f.store(address, data, outcomia::ID);
        }
        admin
    }
    fn rule(
        &self,
        admin: &Pubkey,
        ruling: MultiOutcomeRuling,
        recipient: Pubkey,
        disputer: Pubkey,
    ) -> Instruction {
        ix(
            outcomia::accounts::RuleMultiOutcomeDispute {
                admin: *admin,
                admin_record: Some(pda(&[ADMIN_SEED, admin.as_ref()])),
                protocol_config: pda(&[PROTOCOL_CONFIG_SEED]),
                market: key(),
                dispute: record(),
                dispute_config: pda(&[DISPUTE_CONFIG_SEED]),
                club_market: binding(),
                admin_club_member: member_pda(&self.club, admin),
                admin_club_exit: exit_pda(&self.club, admin),
                admin_position: position(admin),
                bond_vault: bond(),
                recipient,
                disputer,
                club: Some(self.club),
                token_program: anchor_spl::token::ID,
            },
            outcomia::instruction::RuleMultiOutcomeDispute { ruling },
        )
    }
    fn expire(&self, recipient: Pubkey, disputer: Pubkey) -> Instruction {
        ix(
            outcomia::accounts::ExpireMultiOutcomeDispute {
                market: key(),
                dispute: record(),
                bond_vault: bond(),
                dispute_config: pda(&[DISPUTE_CONFIG_SEED]),
                recipient,
                disputer,
                club_market: binding(),
                club: Some(self.club),
                token_program: anchor_spl::token::ID,
            },
            outcomia::instruction::ExpireMultiOutcomeDispute {},
        )
    }
    fn void(&self, admin: &Pubkey) -> Instruction {
        ix(
            outcomia::accounts::VoidStrandedMultiOutcome {
                admin: *admin,
                admin_record: pda(&[ADMIN_SEED, admin.as_ref()]),
                market: key(),
                club_market: binding(),
                admin_club_member: member_pda(&self.club, admin),
                admin_club_exit: exit_pda(&self.club, admin),
                admin_position: position(admin),
            },
            outcomia::instruction::VoidStrandedMultiOutcome {},
        )
    }
    fn settle(&self, payer: &Pubkey) -> Instruction {
        ix(
            outcomia::accounts::SettleClubMultiOutcomeMarket {
                payer: *payer,
                club: self.club,
                club_market: binding(),
                market: key(),
                dispute: record(),
                settlement: pda(&[CLUB_MARKET_SETTLED_SEED, binding().as_ref()]),
                system_program: system_program::ID,
            },
            outcomia::instruction::SettleClubMultiOutcomeMarket {},
        )
    }
    fn withdraw_club_fees(&self, owner: &Pubkey, destination: Pubkey, amount: u64) -> Instruction {
        let mint = self.f.mint;
        ix(
            outcomia::accounts::WithdrawClubMultiOutcomeFees {
                owner: *owner,
                club: self.club,
                club_market: binding(),
                market: key(),
                mint,
                destination,
                vault_authority: pda(&[ASSET_AUTHORITY_SEED, mint.as_ref()]),
                asset_vault: pda(&[ASSET_VAULT_SEED, mint.as_ref()]),
                token_program: anchor_spl::token::ID,
            },
            outcomia::instruction::WithdrawClubMultiOutcomeFees { amount },
        )
    }
    /// The protocol's share: anyone sweeps it, only to the treasury.
    fn sweep(&self, destination: Pubkey) -> Instruction {
        let mint = self.f.mint;
        ix(
            outcomia::accounts::SweepMultiOutcomeFees {
                dispute_config: pda(&[DISPUTE_CONFIG_SEED]),
                market: key(),
                book: book(),
                mint,
                destination,
                vault_authority: pda(&[ASSET_AUTHORITY_SEED, mint.as_ref()]),
                asset_vault: pda(&[ASSET_VAULT_SEED, mint.as_ref()]),
                token_program: anchor_spl::token::ID,
            },
            outcomia::instruction::SweepMultiOutcomeFees {},
        )
    }
    fn dispute(&self) -> MarketDispute {
        self.f.load(&record())
    }
    fn holds(&self) -> u32 {
        self.f.load::<Club>(&self.club).dispute_holds
    }
    fn live(&self) -> u32 {
        self.f.load::<Club>(&self.club).live_markets
    }
    /// Proposed Draw and disputed by a member holding a split; returns the
    /// disputer and their wallet token account (10 tokens before the bond).
    fn disputed(treasury: &Pubkey) -> (Self, Keypair, Pubkey) {
        let mut c = Clubs::disputable(treasury);
        let disputer = c.trader(true);
        let ix = c.set(&disputer.pubkey(), 3, true);
        c.f.ok(&disputer, ix);
        c.proposed();
        let token = c.f.token_account(&disputer.pubkey(), 10_000_000);
        let ix = c.open_dispute(&disputer.pubkey(), token, Some(c.club));
        c.f.ok(&disputer, ix);
        (c, disputer, token)
    }
}

#[test]
fn club_admins_propose_and_anyone_finalizes_after_the_club_window() {
    let mut c = Clubs::disputable(&Pubkey::new_unique());
    let owner = c.f.owner.insecure_clone();
    let member = c.trader(true);
    let draw = MultiOutcomeResolution::Winner(outcome(1));

    // Not before trading closes, not by a plain member, not an unknown outcome.
    let ix = c.propose(&owner.pubkey(), draw, false);
    assert!(c.f.send(&owner, ix).is_err());
    c.f.set_clock(CLOSE);
    let ix = c.propose(&member.pubkey(), draw, false);
    c.f.fails(&member, ix, "UnauthorizedClubAdmin");
    let ix = c.propose(
        &owner.pubkey(),
        MultiOutcomeResolution::Winner(OutcomeId::new(3, 4).unwrap()),
        false,
    );
    c.f.fails(&owner, ix, "InvalidMultiOutcomeId");
    let ix = c.propose(&owner.pubkey(), draw, false);
    c.f.ok(&owner, ix);
    let state = c.dispute();
    assert_eq!(
        (state.market, state.club_market, state.window_seconds),
        (key(), true, WINDOW)
    );

    // The public instructions never reach a club market.
    let public = club_fixture::ix(
        outcomia::accounts::AdvanceMultiOutcome {
            market: key(),
            dispute: record(),
        },
        outcomia::instruction::AdvanceMultiOutcome { action: 2 },
    );
    c.f.fails(&owner, public, "ConstraintSeeds");

    // The review delay has passed but not the club window; a correction
    // inside the delay restarts it.
    c.f.set_clock(CLOSE + 10);
    let ix = c.finalize();
    c.f.fails(&owner, ix, "DisputeWindowOpen");
    c.f.set_clock(CLOSE + 5);
    let away = MultiOutcomeResolution::Winner(outcome(2));
    let ix = c.propose(&owner.pubkey(), away, true);
    c.f.ok(&owner, ix);
    c.f.set_clock(CLOSE + 5 + WINDOW as i64);
    let ix = c.finalize();
    c.f.ok(&member, ix);
    let m = c.market();
    assert_eq!(
        (m.status, m.final_outcome),
        (PredictionStatus::Resolved, Some(away))
    );
}

#[test]
fn a_club_dispute_holds_the_deposit_and_an_overturn_marks_the_penalty() {
    let treasury = Keypair::new();
    let (mut c, disputer, token) = Clubs::disputed(&treasury.pubkey());
    assert_eq!(c.holds(), 1, "the club's deposit is held");
    assert_eq!(c.f.token_amount(&token), 9_000_000, "1-token bond");
    let anyone = c.f.owner.insecure_clone();
    c.f.set_clock(CLOSE + WINDOW as i64);
    let ix = c.finalize();
    c.f.fails(&anyone, ix, "DisputeOpen");

    // A club admin can't rule or void; a protocol admin without a club role can.
    let club_admin = c.protocol_admin(true);
    let ix = c.rule(
        &club_admin.pubkey(),
        MultiOutcomeRuling::Invalid,
        token,
        disputer.pubkey(),
    );
    c.f.fails(&club_admin, ix, "IneligibleDisputeRuler");
    let ix = c.void(&club_admin.pubkey());
    c.f.fails(&club_admin, ix, "IneligibleDisputeRuler");
    let admin = c.protocol_admin(false);
    let ix = c.rule(
        &admin.pubkey(),
        MultiOutcomeRuling::Overturn(outcome(2)),
        token,
        disputer.pubkey(),
    );
    c.f.ok(&admin, ix);
    assert_eq!(c.f.token_amount(&token), 10_000_000, "bond refunded");
    let m = c.market();
    assert_eq!(
        m.final_outcome,
        Some(MultiOutcomeResolution::Winner(outcome(2)))
    );
    let record = c.dispute();
    assert_eq!(record.state, DisputeState::Overturned);
    assert!(record.club_penalty_due);
    assert_eq!(c.holds(), 1, "an uncollected penalty keeps the hold");
    // The penalty blocks settlement.
    let ix = c.settle(&anyone.pubkey());
    c.f.fails(&anyone, ix, "ClubDisputeHold");
}

#[test]
fn a_club_dispute_needs_the_club_and_an_upheld_one_releases_the_hold() {
    let treasury = Keypair::new();
    let mut c = Clubs::disputable(&treasury.pubkey());
    let disputer = c.trader(true);
    let ix = c.set(&disputer.pubkey(), 3, true);
    c.f.ok(&disputer, ix);
    c.proposed();
    let token = c.f.token_account(&disputer.pubkey(), 10_000_000);
    let ix = c.open_dispute(&disputer.pubkey(), token, None);
    c.f.fails(&disputer, ix, "InvalidClubMarket");
    let ix = c.open_dispute(&disputer.pubkey(), token, Some(c.club));
    c.f.ok(&disputer, ix);

    let admin = c.protocol_admin(false);
    let to_treasury = c.f.token_account(&treasury.pubkey(), 0);
    let ix = c.rule(
        &admin.pubkey(),
        MultiOutcomeRuling::Uphold,
        to_treasury,
        disputer.pubkey(),
    );
    c.f.ok(&admin, ix);
    assert_eq!(c.f.token_amount(&to_treasury), 1_000_000);
    let record = c.dispute();
    assert_eq!(record.state, DisputeState::Upheld);
    assert!(!record.club_penalty_due);
    assert_eq!(c.holds(), 0);
    assert_eq!(
        c.market().final_outcome,
        Some(MultiOutcomeResolution::Winner(outcome(1)))
    );
}

#[test]
fn an_expired_club_dispute_voids_the_market_and_it_settles_once() {
    let treasury = Keypair::new();
    let (mut c, disputer, _) = Clubs::disputed(&treasury.pubkey());
    let anyone = c.f.owner.insecure_clone();
    let to_treasury = c.f.token_account(&treasury.pubkey(), 0);
    let end = c.dispute().ruling_end();
    c.f.set_clock(end);
    let ix = c.expire(to_treasury, disputer.pubkey());
    c.f.ok(&anyone, ix);
    assert_eq!(
        c.market().final_outcome,
        Some(MultiOutcomeResolution::Invalid)
    );
    assert_eq!(c.dispute().state, DisputeState::Expired);
    assert!(!c.dispute().club_penalty_due);
    assert_eq!(c.holds(), 0);

    let live = c.live();
    let ix = c.settle(&anyone.pubkey());
    c.f.ok(&anyone, ix);
    assert_eq!(c.live(), live - 1);
    let ix = c.settle(&anyone.pubkey());
    assert!(c.f.send(&anyone, ix).is_err(), "settles only once");
}

#[test]
fn club_fees_are_withdrawn_before_the_market_settles() {
    let treasury = Pubkey::new_unique();
    let mut c = Clubs::disputable(&treasury);
    let (a, t) = (c.trader(true), c.trader(true));
    let ix = c.place(&a.pubkey(), 1, ASK, 500_000, 3);
    // A needs Draw contracts to sell: split first.
    let split = c.set(&a.pubkey(), 3, true);
    c.f.ok(&a, split);
    c.f.ok(&a, ix);
    let ask = c.next_id() - 1;
    let ix = c.take(&t.pubkey(), ask, 1, BID, 500_000, 3);
    c.f.ok(&t, ix);
    let (book_fees, club_fees) = c.fees();
    assert_eq!((book_fees, club_fees), (7_500, 7_500));
    c.resolve(MultiOutcomeResolution::Winner(outcome(1)));

    let owner = c.f.owner.insecure_clone();
    let ix = c.settle(&owner.pubkey());
    c.f.fails(&owner, ix, "ClubFeesNotWithdrawn");
    // Only the club owner withdraws the club's share, to their own account.
    let to_member = c.f.token_account(&a.pubkey(), 0);
    let ix = c.withdraw_club_fees(&a.pubkey(), to_member, club_fees);
    c.f.fails(&a, ix, "UnauthorizedClubOwner");
    let to_owner = c.f.token_account(&owner.pubkey(), 0);
    let ix = c.withdraw_club_fees(&owner.pubkey(), to_owner, club_fees + 1);
    c.f.fails(&owner, ix, "InsufficientFreeBalance");
    let ix = c.withdraw_club_fees(&owner.pubkey(), to_owner, club_fees);
    c.f.ok(&owner, ix);
    assert_eq!(c.f.token_amount(&to_owner), club_fees);
    let ix = c.settle(&owner.pubkey());
    c.f.ok(&owner, ix);

    // The protocol's share: anyone sweeps it, and only to the treasury. The
    // public super-admin withdrawal can't reach a club book.
    let sa = c.f.super_admin.insecure_clone();
    let to_treasury = c.f.token_account(&treasury, 0);
    let mint = c.f.mint;
    let public = club_fixture::ix(
        outcomia::accounts::WithdrawMultiOutcomeFees {
            super_admin: sa.pubkey(),
            protocol_config: pda(&[PROTOCOL_CONFIG_SEED]),
            dispute_config: pda(&[DISPUTE_CONFIG_SEED]),
            market: key(),
            book: book(),
            mint,
            destination: to_treasury,
            vault_authority: pda(&[ASSET_AUTHORITY_SEED, mint.as_ref()]),
            asset_vault: pda(&[ASSET_VAULT_SEED, mint.as_ref()]),
            token_program: anchor_spl::token::ID,
        },
        outcomia::instruction::WithdrawMultiOutcomeFees { amount: book_fees },
    );
    c.f.fails(&sa, public, "ConstraintSeeds");
    let ix = c.sweep(to_owner);
    c.f.fails(&owner, ix, "ConstraintTokenOwner");
    let ix = c.sweep(to_treasury);
    c.f.ok(&owner, ix);
    assert_eq!(c.f.token_amount(&to_treasury), book_fees);
    assert_eq!(c.fees(), (0, 0));
}
