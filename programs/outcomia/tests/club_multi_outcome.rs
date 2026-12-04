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
