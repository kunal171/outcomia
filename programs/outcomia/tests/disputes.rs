//! LiteSVM coverage for outcome disputes (club rules milestone 3) on binary
//! markets: settings, the window, opening with a bond, eligible rulers,
//! rulings, expiry, and finalization held by a window or an open dispute.

#![allow(clippy::result_large_err)]

#[path = "support/club_fixture.rs"]
mod club_fixture;
use club_fixture::*;

/// Club dispute window and ruling deadline used by these tests.
const WINDOW: u64 = 500;
const DEADLINE: u64 = 1_000;
const MARKET: u8 = 1;
/// The fixture's club markets close at NOW + 10,000 and delay 10 seconds.
const PROPOSED_AT: i64 = NOW + 10_000;

fn market() -> Pubkey {
    market_pda(&[MARKET; 32])
}
fn record_pda() -> Pubkey {
    pda(&[MARKET_DISPUTE_SEED, market().as_ref()])
}
fn bond_pda() -> Pubkey {
    pda(&[DISPUTE_BOND_SEED, market().as_ref()])
}

fn exit_pda(club: &Pubkey, wallet: &Pubkey) -> Pubkey {
    pda(&[CLUB_ADMIN_EXIT_SEED, club.as_ref(), wallet.as_ref()])
}

/// A funded club with one open market, the owner as club admin.
struct Disputes {
    f: Fixture,
    club: Pubkey,
    treasury: Keypair,
}

impl Disputes {
    fn new() -> Self {
        let mut f = Fixture::new();
        f.configure();
        let club = f.create_club(1, ClubKind::Private);
        f.fund_usdc(club, 100_000_000);
        let owner = f.owner.insecure_clone();
        f.ok(&owner, f.create_market(club, MARKET, None));
        f.ok(&owner, f.open_market(club, MARKET, None));
        let mut d = Disputes {
            f,
            club,
            treasury: Keypair::new(),
        };
        let sa = d.f.super_admin.insecure_clone();
        let config = d.set_config(&sa.pubkey(), WINDOW, 100, 1, DEADLINE, d.treasury.pubkey());
        d.f.ok(&sa, config);
        d
    }
    fn set_config(
        &self,
        signer: &Pubkey,
        club_window: u64,
        regular_window: u64,
        bond: u64,
        deadline: u64,
        treasury: Pubkey,
    ) -> Instruction {
        ix(
            outcomia::accounts::SetDisputeConfig {
                super_admin: *signer,
                protocol_config: pda(&[PROTOCOL_CONFIG_SEED]),
                dispute_config: pda(&[DISPUTE_CONFIG_SEED]),
                system_program: system_program::ID,
            },
            outcomia::instruction::SetDisputeConfig {
                club_window_seconds: club_window,
                regular_window_seconds: regular_window,
                bond_tokens: bond,
                ruling_deadline_seconds: deadline,
                treasury,
            },
        )
    }
    fn propose(&self, outcome: PredictionResolution, correction: bool) -> Instruction {
        let admin = self.f.owner.pubkey();
        ix(
            outcomia::accounts::ProposeClubPrediction {
                admin,
                club_market: pda(&[CLUB_MARKET_SEED, market().as_ref()]),
                market: market(),
                admin_member: member_pda(&self.club, &admin),
                dispute_config: pda(&[DISPUTE_CONFIG_SEED]),
                dispute: record_pda(),
                system_program: system_program::ID,
            },
            outcomia::instruction::ProposeClubPrediction {
                outcome,
                evidence_uri: format!("ar://{}", "e".repeat(43)),
                evidence_hash: [5; 32],
                correction,
            },
        )
    }
    fn finalize(&self) -> Instruction {
        ix(
            outcomia::accounts::AdvanceClubPrediction {
                market: market(),
                dispute: record_pda(),
            },
            outcomia::instruction::AdvanceClubPrediction { action: 2 },
        )
    }
    /// Proposes YES right after trading closes.
    fn proposed(mut self) -> Self {
        self.f.set_clock(PROPOSED_AT);
        let owner = self.f.owner.insecure_clone();
        let ix = self.propose(PredictionResolution::Yes, false);
        self.f.ok(&owner, ix);
        self
    }
    /// A wallet holding `yes` contracts and 10 collateral tokens.
    fn holder(&mut self, yes: u64) -> (Keypair, Pubkey) {
        let wallet = Keypair::new();
        self.f.svm.airdrop(&wallet.pubkey(), SOL).unwrap();
        let (address, bump) = Pubkey::find_program_address(
            &[
                PREDICTION_POSITION_SEED,
                market().as_ref(),
                wallet.pubkey().as_ref(),
            ],
            &outcomia::ID,
        );
        let mut data = Vec::new();
        PredictionPosition {
            market: market(),
            owner: wallet.pubkey(),
            collateral_free: 0,
            collateral_locked: 0,
            yes_free: yes,
            yes_locked: 0,
            no_free: 0,
            no_locked: 0,
            bump,
        }
        .try_serialize(&mut data)
        .unwrap();
        self.f.store(address, data, outcomia::ID);
        let token = self.f.token_account(&wallet.pubkey(), 10_000_000);
        (wallet, token)
    }
    fn open(&self, disputer: &Pubkey, token: Pubkey) -> Instruction {
        ix(
            outcomia::accounts::OpenPredictionDispute {
                disputer: *disputer,
                market: market(),
                dispute: record_pda(),
                position: pda(&[
                    PREDICTION_POSITION_SEED,
                    market().as_ref(),
                    disputer.as_ref(),
                ]),
                dispute_config: pda(&[DISPUTE_CONFIG_SEED]),
                mint: self.f.mint,
                disputer_token: token,
                bond_vault: bond_pda(),
                club_market: pda(&[CLUB_MARKET_SEED, market().as_ref()]),
                club: Some(self.club),
                token_program: anchor_spl::token::ID,
                system_program: system_program::ID,
            },
            outcomia::instruction::OpenPredictionDispute {},
        )
    }
    /// A protocol admin, optionally also a club admin of the test club.
    fn admin(&mut self, club_admin: bool) -> Keypair {
        let admin = Keypair::new();
        self.f.svm.airdrop(&admin.pubkey(), SOL).unwrap();
        self.admin_record(&admin.pubkey());
        if club_admin {
            let (address, bump) = Pubkey::find_program_address(
                &[
                    CLUB_MEMBER_SEED,
                    self.club.as_ref(),
                    admin.pubkey().as_ref(),
                ],
                &outcomia::ID,
            );
            let mut data = Vec::new();
            ClubMember {
                club: self.club,
                wallet: admin.pubkey(),
                role: ClubRole::Admin,
                joined_at: NOW,
                bump,
            }
            .try_serialize(&mut data)
            .unwrap();
            self.f.store(address, data, outcomia::ID);
        }
        admin
    }
    fn admin_record(&mut self, wallet: &Pubkey) {
        let (address, bump) =
            Pubkey::find_program_address(&[ADMIN_SEED, wallet.as_ref()], &outcomia::ID);
        let mut data = Vec::new();
        AdminRecord {
            authority: *wallet,
            added_by: *wallet,
            status: AdminStatus::Active,
            bump,
        }
        .try_serialize(&mut data)
        .unwrap();
        self.f.store(address, data, outcomia::ID);
    }
    fn rule(
        &self,
        admin: &Pubkey,
        ruling: PredictionRuling,
        recipient: Pubkey,
        disputer: Pubkey,
    ) -> Instruction {
        ix(
            outcomia::accounts::RulePredictionDispute {
                admin: *admin,
                admin_record: Some(pda(&[ADMIN_SEED, admin.as_ref()])),
                protocol_config: pda(&[PROTOCOL_CONFIG_SEED]),
                market: market(),
                dispute: record_pda(),
                dispute_config: pda(&[DISPUTE_CONFIG_SEED]),
                club_market: pda(&[CLUB_MARKET_SEED, market().as_ref()]),
                admin_club_member: member_pda(&self.club, admin),
                admin_club_exit: exit_pda(&self.club, admin),
                admin_position: pda(&[PREDICTION_POSITION_SEED, market().as_ref(), admin.as_ref()]),
                bond_vault: bond_pda(),
                recipient,
                disputer,
                club: Some(self.club),
                token_program: anchor_spl::token::ID,
            },
            outcomia::instruction::RulePredictionDispute { ruling },
        )
    }
    fn expire(&self, recipient: Pubkey, disputer: Pubkey) -> Instruction {
        ix(
            outcomia::accounts::ExpirePredictionDispute {
                market: market(),
                dispute: record_pda(),
                dispute_config: pda(&[DISPUTE_CONFIG_SEED]),
                bond_vault: bond_pda(),
                recipient,
                disputer,
                club_market: pda(&[CLUB_MARKET_SEED, market().as_ref()]),
                club: Some(self.club),
                token_program: anchor_spl::token::ID,
            },
            outcomia::instruction::ExpirePredictionDispute {},
        )
    }
    fn record(&self) -> MarketDispute {
        self.f.load(&record_pda())
    }
    fn market(&self) -> PredictionMarket {
        self.f.load(&market())
    }
    /// Proposed YES, disputed by a 5-contract holder; returns the disputer and
    /// their token account.
    fn disputed() -> (Self, Keypair, Pubkey) {
        let mut d = Disputes::new().proposed();
        let (disputer, token) = d.holder(5);
        let ix = d.open(&disputer.pubkey(), token);
        d.f.ok(&disputer, ix);
        (d, disputer, token)
    }
}

#[test]
fn only_the_super_admin_sets_valid_dispute_settings() {
    let mut d = Disputes::new();
    let owner = d.f.owner.insecure_clone();
    let treasury = d.treasury.pubkey();
    let ix = d.set_config(&owner.pubkey(), 1, 1, 1, 1, treasury);
    d.f.fails(&owner, ix, "UnauthorizedSuperAdmin");
    let sa = d.f.super_admin.insecure_clone();
    let month = 30 * 24 * 60 * 60;
    for (club, regular, bond, deadline, treasury) in [
        (0, 1, 1, 1, treasury),
        (1, 0, 1, 1, treasury),
        (1, 1, 0, 1, treasury),
        (1, 1, 1, 0, treasury),
        (month + 1, 1, 1, 1, treasury),
        (1, 1, 1, 1, Pubkey::default()),
    ] {
        let ix = d.set_config(&sa.pubkey(), club, regular, bond, deadline, treasury);
        d.f.fails(&sa, ix, "InvalidDisputeConfig");
    }
    let config: DisputeConfig = d.f.load(&pda(&[DISPUTE_CONFIG_SEED]));
    assert_eq!(
        (
            config.club_window_seconds,
            config.regular_window_seconds,
            config.bond_tokens
        ),
        (WINDOW, 100, 1)
    );
    assert_eq!(config.treasury, d.treasury.pubkey());
}

#[test]
fn a_club_proposal_records_the_club_window_and_holds_finalization() {
    let mut d = Disputes::new().proposed();
    let record = d.record();
    assert_eq!(
        (
            record.market,
            record.window_seconds,
            record.club_market,
            record.state
        ),
        (market(), WINDOW, true, DisputeState::None)
    );
    let anyone = d.f.owner.insecure_clone();
    // The 10-second review delay has passed, but not the 500-second window.
    d.f.set_clock(PROPOSED_AT + 10);
    let ix = d.finalize();
    d.f.fails(&anyone, ix, "DisputeWindowOpen");
    // A correction (inside the review delay) restarts the window.
    d.f.set_clock(PROPOSED_AT + 5);
    let ix = d.propose(PredictionResolution::No, true);
    d.f.ok(&anyone, ix);
    d.f.set_clock(PROPOSED_AT + WINDOW as i64);
    let ix = d.finalize();
    d.f.fails(&anyone, ix, "DisputeWindowOpen");
    d.f.set_clock(PROPOSED_AT + 5 + WINDOW as i64);
    let ix = d.finalize();
    d.f.ok(&anyone, ix);
    let m = d.market();
    assert_eq!(
        (m.status, m.final_outcome),
        (PredictionStatus::Resolved, Some(PredictionResolution::No))
    );
}

#[test]
fn holders_open_one_dispute_inside_the_window_with_a_bond() {
    let mut d = Disputes::new();
    let (holder, token) = d.holder(5);
    // Before any proposal there is no record to dispute.
    let ix = d.open(&holder.pubkey(), token);
    assert!(d.f.send(&holder, ix).is_err());
    d = d.proposed();
    let (empty, empty_token) = d.holder(0);
    let ix = d.open(&empty.pubkey(), empty_token);
    d.f.fails(&empty, ix, "DisputerHoldsNothing");
    let ix = d.open(&holder.pubkey(), token);
    d.f.ok(&holder, ix);
    // One whole token at 6 decimals.
    assert_eq!(d.f.token_amount(&bond_pda()), 1_000_000);
    assert_eq!(d.f.token_amount(&token), 9_000_000);
    let record = d.record();
    assert_eq!(
        (record.state, record.disputer, record.bond_amount),
        (DisputeState::Open, holder.pubkey(), 1_000_000)
    );
    assert_eq!(record.ruling_deadline, PROPOSED_AT + DEADLINE as i64);
    // A second dispute, finalization and corrections all wait for the ruling.
    let (other, other_token) = d.holder(3);
    let ix = d.open(&other.pubkey(), other_token);
    d.f.fails(&other, ix, "DisputeUnavailable");
    let owner = d.f.owner.insecure_clone();
    d.f.set_clock(PROPOSED_AT + 10 + WINDOW as i64);
    let ix = d.finalize();
    d.f.fails(&owner, ix, "DisputeOpen");
    let ix = d.propose(PredictionResolution::No, true);
    assert!(d.f.send(&owner, ix).is_err());
}

#[test]
fn disputes_close_with_the_window() {
    let mut d = Disputes::new().proposed();
    let (holder, token) = d.holder(5);
    d.f.set_clock(PROPOSED_AT + WINDOW as i64);
    let ix = d.open(&holder.pubkey(), token);
    d.f.fails(&holder, ix, "DisputeUnavailable");
}

#[test]
fn creators_resolvers_and_club_admins_cannot_rule() {
    let (mut d, disputer, token) = Disputes::disputed();
    let treasury_token = d.f.token_account(&d.treasury.pubkey(), 0);
    // The owner created the market and, as club admin, resolves it.
    let owner = d.f.owner.insecure_clone();
    d.admin_record(&owner.pubkey());
    let ix = d.rule(
        &owner.pubkey(),
        PredictionRuling::Uphold,
        treasury_token,
        disputer.pubkey(),
    );
    d.f.fails(&owner, ix, "IneligibleDisputeRuler");
    let club_admin = d.admin(true);
    let ix = d.rule(
        &club_admin.pubkey(),
        PredictionRuling::Uphold,
        treasury_token,
        disputer.pubkey(),
    );
    d.f.fails(&club_admin, ix, "IneligibleDisputeRuler");
    // A wallet without an admin record is not an admin at all.
    let stranger = Keypair::new();
    d.f.svm.airdrop(&stranger.pubkey(), SOL).unwrap();
    let ix = d.rule(
        &stranger.pubkey(),
        PredictionRuling::Uphold,
        treasury_token,
        disputer.pubkey(),
    );
    assert!(d.f.send(&stranger, ix).is_err());
    // An upheld bond goes only to the treasury.
    let admin = d.admin(false);
    let ix = d.rule(
        &admin.pubkey(),
        PredictionRuling::Uphold,
        token,
        disputer.pubkey(),
    );
    d.f.fails(&admin, ix, "InvalidBondRecipient");
}

#[test]
fn an_upheld_dispute_finalizes_the_proposal_and_pays_the_treasury() {
    let (mut d, disputer, _) = Disputes::disputed();
    let treasury_token = d.f.token_account(&d.treasury.pubkey(), 0);
    let admin = d.admin(false);
    let ix = d.rule(
        &admin.pubkey(),
        PredictionRuling::Uphold,
        treasury_token,
        disputer.pubkey(),
    );
    d.f.ok(&admin, ix);
    assert_eq!(d.f.token_amount(&treasury_token), 1_000_000);
    assert!(d
        .f
        .svm
        .get_account(&bond_pda())
        .is_none_or(|a| a.lamports == 0));
    let m = d.market();
    assert_eq!(
        (m.status, m.final_outcome),
        (PredictionStatus::Resolved, Some(PredictionResolution::Yes))
    );
    let record = d.record();
    assert_eq!(record.state, DisputeState::Upheld);
    assert_eq!(record.ruled_by, Some(admin.pubkey()));
    assert!(!record.club_penalty_due);
    // The ruling is final (the bond vault is closed too).
    let ix = d.rule(
        &admin.pubkey(),
        PredictionRuling::Invalid,
        treasury_token,
        disputer.pubkey(),
    );
    assert!(d.f.send(&admin, ix).is_err());
    assert_eq!(d.record().state, DisputeState::Upheld);
}

#[test]
fn overturned_and_invalid_rulings_refund_the_bond_and_mark_the_club_penalty() {
    for (ruling, outcome, state) in [
        (
            PredictionRuling::Overturn(PredictionResolution::No),
            PredictionResolution::No,
            DisputeState::Overturned,
        ),
        (
            PredictionRuling::Invalid,
            PredictionResolution::Invalid,
            DisputeState::Invalidated,
        ),
    ] {
        let (mut d, disputer, token) = Disputes::disputed();
        let admin = d.admin(false);
        for bad in [
            PredictionRuling::Overturn(PredictionResolution::Yes),
            PredictionRuling::Overturn(PredictionResolution::Invalid),
        ] {
            let ix = d.rule(&admin.pubkey(), bad, token, disputer.pubkey());
            d.f.fails(&admin, ix, "InvalidDisputeRuling");
        }
        let ix = d.rule(&admin.pubkey(), ruling, token, disputer.pubkey());
        d.f.ok(&admin, ix);
        assert_eq!(d.f.token_amount(&token), 10_000_000);
        let m = d.market();
        assert_eq!(
            (m.status, m.final_outcome),
            (PredictionStatus::Resolved, Some(outcome))
        );
        let record = d.record();
        assert_eq!(record.state, state);
        assert!(record.club_penalty_due);
    }
}

/// The end of the first ruling period, and of the extension.
const FIRST: i64 = PROPOSED_AT + DEADLINE as i64;
const END: i64 = FIRST + DEADLINE as i64;

#[test]
fn an_unruled_dispute_expires_to_invalid_and_loses_the_bond() {
    let (mut d, disputer, token) = Disputes::disputed();
    let anyone = d.f.owner.insecure_clone();
    let treasury = d.f.token_account(&d.treasury.pubkey(), 0);
    // Not after the first period, nor during the extension.
    for now in [FIRST, END - 1] {
        d.f.set_clock(now);
        let ix = d.expire(treasury, disputer.pubkey());
        d.f.fails(&anyone, ix, "DisputeRulingNotExpired");
    }
    d.f.set_clock(END);
    let admin = d.admin(false);
    let ix = d.rule(
        &admin.pubkey(),
        PredictionRuling::Uphold,
        treasury,
        disputer.pubkey(),
    );
    d.f.fails(&admin, ix, "DisputeRulingExpired");
    // Neither the disputer nor the caller gets the bond.
    let other = d.f.token_account(&anyone.pubkey(), 0);
    for wrong in [token, other] {
        let ix = d.expire(wrong, disputer.pubkey());
        d.f.fails(&anyone, ix, "InvalidBondRecipient");
    }
    let ix = d.expire(treasury, disputer.pubkey());
    d.f.ok(&anyone, ix);
    assert_eq!(d.f.token_amount(&token), 9_000_000);
    assert_eq!(d.f.token_amount(&treasury), 1_000_000);
    let m = d.market();
    assert_eq!(
        (m.status, m.final_outcome),
        (
            PredictionStatus::Resolved,
            Some(PredictionResolution::Invalid)
        )
    );
    let record = d.record();
    assert_eq!(record.state, DisputeState::Expired);
    assert!(!record.club_penalty_due);
}

#[test]
fn admins_may_rule_during_the_extension() {
    for now in [FIRST - 1, FIRST, END - 1] {
        let (mut d, disputer, _) = Disputes::disputed();
        let admin = d.admin(false);
        d.f.set_clock(now);
        d.upholds(&admin, &disputer.pubkey());
    }
}

impl Disputes {
    /// Uphold as a wallet that shows no admin record.
    fn uphold_without_record(&mut self, signer: &Pubkey, disputer: &Pubkey) -> Instruction {
        let treasury = self.f.token_account(&self.treasury.pubkey(), 0);
        let mut ix = self.rule(signer, PredictionRuling::Uphold, treasury, *disputer);
        let record = pda(&[ADMIN_SEED, signer.as_ref()]);
        let meta = ix.accounts.iter_mut().find(|m| m.pubkey == record).unwrap();
        meta.pubkey = outcomia::ID;
        ix
    }
    fn set_admin_status(&mut self, wallet: &Pubkey, status: AdminStatus) {
        let (address, bump) =
            Pubkey::find_program_address(&[ADMIN_SEED, wallet.as_ref()], &outcomia::ID);
        let mut data = Vec::new();
        AdminRecord {
            authority: *wallet,
            added_by: *wallet,
            status,
            bump,
        }
        .try_serialize(&mut data)
        .unwrap();
        self.f.store(address, data, outcomia::ID);
    }
}

#[test]
fn the_super_admin_rules_without_a_record_only_during_the_extension() {
    let (mut d, disputer, _) = Disputes::disputed();
    let sa = d.f.super_admin.insecure_clone();
    d.f.set_clock(FIRST - 1);
    let ix = d.uphold_without_record(&sa.pubkey(), &disputer.pubkey());
    d.f.fails(&sa, ix, "UnauthorizedAdmin");
    // Nobody else rules without a record, then or later.
    let stranger = Keypair::new();
    d.f.svm.airdrop(&stranger.pubkey(), SOL).unwrap();
    d.f.set_clock(FIRST);
    let ix = d.uphold_without_record(&stranger.pubkey(), &disputer.pubkey());
    d.f.fails(&stranger, ix, "UnauthorizedAdmin");
    let ix = d.uphold_without_record(&sa.pubkey(), &disputer.pubkey());
    d.f.ok(&sa, ix);
    assert_eq!(d.record().ruled_by, Some(sa.pubkey()));
}

#[test]
fn disabled_admins_never_rule_unless_they_are_the_super_admin_in_the_extension() {
    let (mut d, disputer, _) = Disputes::disputed();
    let admin = d.admin(false);
    d.set_admin_status(&admin.pubkey(), AdminStatus::Disabled);
    let sa = d.f.super_admin.insecure_clone();
    d.set_admin_status(&sa.pubkey(), AdminStatus::Disabled);
    d.f.set_clock(FIRST - 1);
    d.uphold_fails(&admin, &disputer.pubkey(), "AdminDisabled");
    d.uphold_fails(&sa, &disputer.pubkey(), "AdminDisabled");
    d.f.set_clock(FIRST);
    d.uphold_fails(&admin, &disputer.pubkey(), "AdminDisabled");
    d.upholds(&sa, &disputer.pubkey());
}

#[test]
fn a_conflicted_super_admin_cannot_rule_in_the_extension() {
    let (mut d, disputer, _) = Disputes::disputed();
    let sa = d.f.super_admin.insecure_clone();
    let (address, bump) = Pubkey::find_program_address(
        &[
            PREDICTION_POSITION_SEED,
            market().as_ref(),
            sa.pubkey().as_ref(),
        ],
        &outcomia::ID,
    );
    let mut data = Vec::new();
    PredictionPosition {
        market: market(),
        owner: sa.pubkey(),
        collateral_free: 0,
        collateral_locked: 0,
        yes_free: 0,
        yes_locked: 0,
        no_free: 1,
        no_locked: 0,
        bump,
    }
    .try_serialize(&mut data)
    .unwrap();
    d.f.store(address, data, outcomia::ID);
    d.f.set_clock(FIRST);
    let ix = d.uphold_without_record(&sa.pubkey(), &disputer.pubkey());
    d.f.fails(&sa, ix, "IneligibleDisputeRuler");
}

#[test]
fn disputes_opened_before_extensions_keep_their_terms() {
    let (mut d, disputer, token) = Disputes::disputed();
    let mut record = d.record();
    record.extension_seconds = 0;
    let mut data = Vec::new();
    record.try_serialize(&mut data).unwrap();
    data.resize(8 + MarketDispute::INIT_SPACE, 0);
    d.f.store(record_pda(), data, outcomia::ID);
    let anyone = d.f.owner.insecure_clone();
    d.f.set_clock(FIRST);
    let admin = d.admin(false);
    d.uphold_fails(&admin, &disputer.pubkey(), "DisputeRulingExpired");
    let ix = d.expire(token, disputer.pubkey());
    d.f.ok(&anyone, ix);
    assert_eq!(d.f.token_amount(&token), 10_000_000);
}

impl Disputes {
    fn uphold_fails(&mut self, admin: &Keypair, disputer: &Pubkey, error: &str) {
        let treasury = self.f.token_account(&self.treasury.pubkey(), 0);
        let ix = self.rule(
            &admin.pubkey(),
            PredictionRuling::Uphold,
            treasury,
            *disputer,
        );
        self.f.fails(admin, ix, error);
    }
    fn upholds(&mut self, admin: &Keypair, disputer: &Pubkey) {
        let treasury = self.f.token_account(&self.treasury.pubkey(), 0);
        let ix = self.rule(
            &admin.pubkey(),
            PredictionRuling::Uphold,
            treasury,
            *disputer,
        );
        self.f.ok(admin, ix);
    }
    /// Corrects the club's counters for `n` more admins stored directly.
    fn count_admins(&mut self, n: u32) {
        let mut club: Club = self.f.load(&self.club);
        club.member_count += n;
        club.admin_count += n;
        let mut data = Vec::new();
        club.try_serialize(&mut data).unwrap();
        let mut account = self.f.svm.get_account(&self.club).unwrap();
        account.data[..data.len()].copy_from_slice(&data);
        self.f.svm.set_account(self.club, account).unwrap();
    }
    fn leave(&self, wallet: &Pubkey, exit: bool) -> Instruction {
        ix(
            outcomia::accounts::LeaveClub {
                wallet: *wallet,
                club: self.club,
                member: member_pda(&self.club, wallet),
                admin_exit: exit.then(|| exit_pda(&self.club, wallet)),
                system_program: system_program::ID,
            },
            outcomia::instruction::LeaveClub {},
        )
    }
}

#[test]
fn the_disputer_and_holders_cannot_rule() {
    let (mut d, disputer, _) = Disputes::disputed();
    d.admin_record(&disputer.pubkey());
    d.uphold_fails(&disputer, &disputer.pubkey(), "IneligibleDisputeRuler");
    // Also with nothing left in the market: it is still their own dispute.
    let position = pda(&[
        PREDICTION_POSITION_SEED,
        market().as_ref(),
        disputer.pubkey().as_ref(),
    ]);
    d.f.svm.set_account(position, Default::default()).unwrap();
    d.uphold_fails(&disputer, &disputer.pubkey(), "IneligibleDisputeRuler");

    let (holder, _) = d.holder(1);
    d.admin_record(&holder.pubkey());
    d.uphold_fails(&holder, &disputer.pubkey(), "IneligibleDisputeRuler");
    // Another wallet's empty position cannot be shown instead.
    let admin = d.admin(false);
    let treasury = d.f.token_account(&d.treasury.pubkey(), 0);
    let mut ix = d.rule(
        &holder.pubkey(),
        PredictionRuling::Uphold,
        treasury,
        disputer.pubkey(),
    );
    let own = pda(&[
        PREDICTION_POSITION_SEED,
        market().as_ref(),
        holder.pubkey().as_ref(),
    ]);
    let meta = ix.accounts.iter_mut().find(|m| m.pubkey == own).unwrap();
    meta.pubkey = pda(&[
        PREDICTION_POSITION_SEED,
        market().as_ref(),
        admin.pubkey().as_ref(),
    ]);
    d.f.fails(&holder, ix, "ConstraintSeeds");
    // A position without contracts is no conflict.
    let (empty, _) = d.holder(0);
    d.admin_record(&empty.pubkey());
    d.upholds(&empty, &disputer.pubkey());
}

#[test]
fn a_club_admin_cannot_leave_to_rule() {
    let (mut d, disputer, _) = Disputes::disputed();
    let admin = d.admin(true);
    d.count_admins(1);
    let ix = d.leave(&admin.pubkey(), false);
    d.f.fails(&admin, ix, "ClubAdminExitMissing");
    let ix = d.leave(&admin.pubkey(), true);
    d.f.ok(&admin, ix);
    let exit: ClubAdminExit = d.f.load(&exit_pda(&d.club, &admin.pubkey()));
    assert_eq!(
        (exit.club, exit.wallet, exit.left_at),
        (d.club, admin.pubkey(), PROPOSED_AT)
    );
    d.uphold_fails(&admin, &disputer.pubkey(), "IneligibleDisputeRuler");
    // Its exit record cannot be left out.
    let treasury = d.f.token_account(&d.treasury.pubkey(), 0);
    let mut ix = d.rule(
        &admin.pubkey(),
        PredictionRuling::Uphold,
        treasury,
        disputer.pubkey(),
    );
    let own = exit_pda(&d.club, &admin.pubkey());
    let meta = ix.accounts.iter_mut().find(|m| m.pubkey == own).unwrap();
    meta.pubkey = Pubkey::new_unique();
    d.f.fails(&admin, ix, "IneligibleDisputeRuler");
}

#[test]
fn a_removed_or_demoted_club_admin_cannot_rule() {
    let (mut d, disputer, _) = Disputes::disputed();
    let owner = d.f.owner.insecure_clone();
    let (removed, demoted) = (d.admin(true), d.admin(true));
    d.count_admins(2);
    let ix1 = ix(
        outcomia::accounts::RemoveClubMember {
            admin: owner.pubkey(),
            club: d.club,
            admin_member: member_pda(&d.club, &owner.pubkey()),
            member: member_pda(&d.club, &removed.pubkey()),
            wallet: removed.pubkey(),
            admin_exit: Some(exit_pda(&d.club, &removed.pubkey())),
            system_program: system_program::ID,
        },
        outcomia::instruction::RemoveClubMember {},
    );
    d.f.ok(&owner, ix1);
    let demote = |exit: bool| {
        ix(
            outcomia::accounts::SetClubMemberRole {
                owner: owner.pubkey(),
                club: d.club,
                member: member_pda(&d.club, &demoted.pubkey()),
                club_rules: pda(&[CLUB_RULES_CONFIG_SEED]),
                admin_exit: exit.then(|| exit_pda(&d.club, &demoted.pubkey())),
                system_program: system_program::ID,
            },
            outcomia::instruction::SetClubMemberRole {
                role: ClubRole::Member,
            },
        )
    };
    let (without, with) = (demote(false), demote(true));
    d.f.fails(&owner, without, "ClubAdminExitMissing");
    d.f.ok(&owner, with);
    d.uphold_fails(&removed, &disputer.pubkey(), "IneligibleDisputeRuler");
    d.uphold_fails(&demoted, &disputer.pubkey(), "IneligibleDisputeRuler");
}

#[test]
fn a_club_exit_stops_blocking_after_ninety_days() {
    for (seconds, allowed) in [
        (CLUB_ADMIN_EXIT_SECONDS - 1, false),
        (CLUB_ADMIN_EXIT_SECONDS, true),
    ] {
        let (mut d, disputer, _) = Disputes::disputed();
        let admin = d.admin(false);
        let (address, bump) = Pubkey::find_program_address(
            &[
                CLUB_ADMIN_EXIT_SEED,
                d.club.as_ref(),
                admin.pubkey().as_ref(),
            ],
            &outcomia::ID,
        );
        let mut data = Vec::new();
        ClubAdminExit {
            club: d.club,
            wallet: admin.pubkey(),
            left_at: PROPOSED_AT - seconds,
            bump,
        }
        .try_serialize(&mut data)
        .unwrap();
        d.f.store(address, data, outcomia::ID);
        if allowed {
            d.upholds(&admin, &disputer.pubkey());
        } else {
            d.uphold_fails(&admin, &disputer.pubkey(), "IneligibleDisputeRuler");
        }
    }
}

#[test]
fn plain_members_leave_without_an_exit_record() {
    let (mut d, disputer, _) = Disputes::disputed();
    let member = d.admin(true);
    d.count_admins(1);
    let owner = d.f.owner.insecure_clone();
    let demote = ix(
        outcomia::accounts::SetClubMemberRole {
            owner: owner.pubkey(),
            club: d.club,
            member: member_pda(&d.club, &member.pubkey()),
            club_rules: pda(&[CLUB_RULES_CONFIG_SEED]),
            admin_exit: Some(exit_pda(&d.club, &member.pubkey())),
            system_program: system_program::ID,
        },
        outcomia::instruction::SetClubMemberRole {
            role: ClubRole::Member,
        },
    );
    d.f.ok(&owner, demote);
    let before: ClubAdminExit = d.f.load(&exit_pda(&d.club, &member.pubkey()));
    d.f.set_clock(PROPOSED_AT + 50);
    let ix = d.leave(&member.pubkey(), false);
    d.f.ok(&member, ix);
    // Leaving as a member does not touch the earlier admin exit.
    let after: ClubAdminExit = d.f.load(&exit_pda(&d.club, &member.pubkey()));
    assert_eq!((before.left_at, after.left_at), (PROPOSED_AT, PROPOSED_AT));
    d.uphold_fails(&member, &disputer.pubkey(), "IneligibleDisputeRuler");
}

impl Disputes {
    fn club(&self) -> Club {
        self.f.load(&self.club)
    }
    fn edit_club(&mut self, edit: impl FnOnce(&mut Club)) {
        let mut club = self.club();
        edit(&mut club);
        let mut data = Vec::new();
        club.try_serialize(&mut data).unwrap();
        let mut account = self.f.svm.get_account(&self.club).unwrap();
        account.data[..data.len()].copy_from_slice(&data);
        self.f.svm.set_account(self.club, account).unwrap();
    }
    fn settle(&self) -> Instruction {
        let binding = pda(&[CLUB_MARKET_SEED, market().as_ref()]);
        ix(
            outcomia::accounts::SettleClubMarket {
                payer: self.f.owner.pubkey(),
                club: self.club,
                club_market: binding,
                market: market(),
                dispute: record_pda(),
                settlement: pda(&[CLUB_MARKET_SETTLED_SEED, binding.as_ref()]),
                system_program: system_program::ID,
            },
            outcomia::instruction::SettleClubMarket {},
        )
    }
    fn close(&mut self) -> Instruction {
        let owner = self.f.owner.pubkey();
        let token = self.f.token_account(&owner, 0);
        ix(
            outcomia::accounts::CloseClub {
                owner,
                club: self.club,
                owner_record: pda(&[CLUB_OWNER_SEED, owner.as_ref()]),
                owner_member: member_pda(&self.club, &owner),
                listing: pda(&[CLUB_LISTING_SEED, self.club.as_ref()]),
                deposit_vault: Some(pda(&[CLUB_DEPOSIT_VAULT_SEED, self.club.as_ref()])),
                owner_token: Some(token),
                token_program: Some(anchor_spl::token::ID),
            },
            outcomia::instruction::CloseClub {},
        )
    }
    fn make_private(&mut self) -> Instruction {
        let owner = self.f.owner.pubkey();
        let token = self.f.token_account(&owner, 0);
        ix(
            outcomia::accounts::SetClubKind {
                owner,
                club: self.club,
                club_rules: pda(&[CLUB_RULES_CONFIG_SEED]),
                listing: pda(&[CLUB_LISTING_SEED, self.club.as_ref()]),
                price_update: None,
                deposit_vault: Some(pda(&[CLUB_DEPOSIT_VAULT_SEED, self.club.as_ref()])),
                owner_token: Some(token),
                token_program: Some(anchor_spl::token::ID),
            },
            outcomia::instruction::SetClubKind {
                kind: ClubKind::Private,
            },
        )
    }
    fn ruled(ruling: PredictionRuling) -> Self {
        let (mut d, disputer, token) = Disputes::disputed();
        let admin = d.admin(false);
        let recipient = match ruling {
            PredictionRuling::Uphold => d.f.token_account(&d.treasury.pubkey(), 0),
            _ => token,
        };
        let ix = d.rule(&admin.pubkey(), ruling, recipient, disputer.pubkey());
        d.f.ok(&admin, ix);
        d
    }
}

#[test]
fn a_club_cannot_settle_or_close_while_a_penalty_is_due() {
    for ruling in [
        PredictionRuling::Overturn(PredictionResolution::No),
        PredictionRuling::Invalid,
    ] {
        let mut d = Disputes::ruled(ruling);
        let owner = d.f.owner.insecure_clone();
        assert_eq!(d.club().dispute_holds, 1);
        let ix = d.settle();
        d.f.fails(&owner, ix, "ClubDisputeHold");
        // Not even with every market settled some other way.
        d.edit_club(|c| c.live_markets = 0);
        let ix = d.close();
        d.f.fails(&owner, ix, "ClubDisputeHold");
        assert!(!d.club().closed && d.club().deposit_amount == 100_000_000);
    }
}

#[test]
fn a_penalty_marked_before_holds_existed_still_blocks_settlement() {
    let mut d = Disputes::ruled(PredictionRuling::Invalid);
    d.edit_club(|c| c.dispute_holds = 0);
    let owner = d.f.owner.insecure_clone();
    let ix = d.settle();
    d.f.fails(&owner, ix, "ClubDisputeHold");
}

#[test]
fn a_club_found_right_settles_and_closes() {
    let mut d = Disputes::ruled(PredictionRuling::Uphold);
    assert_eq!(d.club().dispute_holds, 0);
    let owner = d.f.owner.insecure_clone();
    let ix = d.settle();
    d.f.ok(&owner, ix);
    let ix = d.close();
    d.f.ok(&owner, ix);
    assert!(d.club().closed);
}

#[test]
fn an_expired_dispute_releases_the_club() {
    let (mut d, disputer, _) = Disputes::disputed();
    assert_eq!(d.club().dispute_holds, 1);
    let treasury = d.f.token_account(&d.treasury.pubkey(), 0);
    let anyone = d.f.owner.insecure_clone();
    d.f.set_clock(END);
    let ix = d.expire(treasury, disputer.pubkey());
    d.f.ok(&anyone, ix);
    assert_eq!(d.club().dispute_holds, 0);
    assert!(!d.record().club_held);
}

#[test]
fn the_excess_deposit_stays_while_a_dispute_is_open() {
    let (mut d, disputer, _) = Disputes::disputed();
    let owner = d.f.owner.insecure_clone();
    d.edit_club(|c| c.kind = ClubKind::Public);
    // More than a private club needs, so switching would refund some.
    let deposit = 1_000_000_000;
    d.edit_club(|c| c.deposit_amount = deposit);
    let ix = d.make_private();
    d.f.fails(&owner, ix, "ClubDisputeHold");
    let admin = d.admin(false);
    d.upholds(&admin, &disputer.pubkey());
    let vault = pda(&[CLUB_DEPOSIT_VAULT_SEED, d.club.as_ref()]);
    let mut account = d.f.svm.get_account(&vault).unwrap();
    account.data[64..72].copy_from_slice(&u64::to_le_bytes(deposit));
    d.f.svm.set_account(vault, account).unwrap();
    let ix = d.make_private();
    d.f.ok(&owner, ix);
    assert!(d.club().deposit_amount < deposit);
}

#[test]
fn a_club_market_dispute_needs_its_own_club() {
    let mut d = Disputes::new().proposed();
    let (disputer, token) = d.holder(5);
    let other = d.f.create_club(2, ClubKind::Private);
    for club in [None, Some(other)] {
        let mut ix = d.open(&disputer.pubkey(), token);
        let own = d.club;
        let meta = ix.accounts.iter_mut().find(|m| m.pubkey == own).unwrap();
        meta.pubkey = club.unwrap_or(outcomia::ID);
        meta.is_writable = club.is_some();
        d.f.fails(&disputer, ix, "InvalidClubMarket");
    }
    let ix = d.open(&disputer.pubkey(), token);
    d.f.ok(&disputer, ix);
}

#[test]
fn a_dispute_opened_before_holds_existed_can_still_be_ruled_on() {
    for (ruling, holds) in [
        (PredictionRuling::Uphold, 0),
        (PredictionRuling::Invalid, 1),
    ] {
        let (mut d, disputer, token) = Disputes::disputed();
        let mut record = d.record();
        record.club_held = false;
        let mut data = Vec::new();
        record.try_serialize(&mut data).unwrap();
        data.resize(8 + MarketDispute::INIT_SPACE, 0);
        d.f.store(record_pda(), data, outcomia::ID);
        d.edit_club(|c| c.dispute_holds = 0);
        let recipient = match ruling {
            PredictionRuling::Uphold => d.f.token_account(&d.treasury.pubkey(), 0),
            _ => token,
        };
        let admin = d.admin(false);
        let ix = d.rule(&admin.pubkey(), ruling, recipient, disputer.pubkey());
        d.f.ok(&admin, ix);
        assert_eq!(d.club().dispute_holds, holds);
    }
}

/// When the fixture's club market (closing at PROPOSED_AT) may be voided.
const STRANDED: i64 = PROPOSED_AT + STRANDED_MARKET_SECONDS;

impl Disputes {
    fn void(&self, admin: &Pubkey) -> Instruction {
        ix(
            outcomia::accounts::VoidStrandedPrediction {
                admin: *admin,
                admin_record: pda(&[ADMIN_SEED, admin.as_ref()]),
                market: market(),
                club_market: pda(&[CLUB_MARKET_SEED, market().as_ref()]),
                admin_club_member: member_pda(&self.club, admin),
                admin_club_exit: exit_pda(&self.club, admin),
                admin_position: pda(&[PREDICTION_POSITION_SEED, market().as_ref(), admin.as_ref()]),
            },
            outcomia::instruction::VoidStrandedPrediction {},
        )
    }
}

#[test]
fn an_admin_voids_a_market_nobody_resolved_for_sixty_days() {
    let mut d = Disputes::new();
    let admin = d.admin(false);
    d.f.set_clock(STRANDED - 1);
    let ix = d.void(&admin.pubkey());
    d.f.fails(&admin, ix, "PredictionMarketNotStranded");
    d.f.set_clock(STRANDED);
    let stranger = Keypair::new();
    d.f.svm.airdrop(&stranger.pubkey(), SOL).unwrap();
    let ix = d.void(&stranger.pubkey());
    d.f.fails(&stranger, ix, "AccountNotInitialized");
    let ix = d.void(&admin.pubkey());
    d.f.ok(&admin, ix);
    let m = d.market();
    assert_eq!(
        (m.status, m.final_outcome),
        (
            PredictionStatus::Resolved,
            Some(PredictionResolution::Invalid)
        )
    );
    // Once only, and settlement works as for any resolved market.
    let ix = d.void(&admin.pubkey());
    d.f.svm.expire_blockhash();
    d.f.fails(&admin, ix, "PredictionMarketNotStranded");
    let owner = d.f.owner.insecure_clone();
    let ix = d.settle();
    d.f.ok(&owner, ix);
}

#[test]
fn a_proposed_market_is_not_stranded() {
    let mut d = Disputes::new().proposed();
    let admin = d.admin(false);
    d.f.set_clock(STRANDED + 1);
    let ix = d.void(&admin.pubkey());
    d.f.fails(&admin, ix, "PredictionMarketNotStranded");
}

#[test]
fn conflicted_or_disabled_admins_cannot_void_a_market() {
    let mut d = Disputes::new();
    d.f.set_clock(STRANDED);
    // Creator and club admin; another club admin; a holder; a disabled admin.
    let owner = d.f.owner.insecure_clone();
    d.admin_record(&owner.pubkey());
    let club_admin = d.admin(true);
    let (holder, _) = d.holder(1);
    d.admin_record(&holder.pubkey());
    for admin in [&owner, &club_admin, &holder] {
        let ix = d.void(&admin.pubkey());
        d.f.fails(admin, ix, "IneligibleDisputeRuler");
    }
    let disabled = d.admin(false);
    d.set_admin_status(&disabled.pubkey(), AdminStatus::Disabled);
    let ix = d.void(&disabled.pubkey());
    d.f.fails(&disabled, ix, "AdminDisabled");
}

/// A club market keeps the club window: the instruction only takes public
/// binary markets.
#[test]
fn a_club_market_cannot_get_its_own_window() {
    let mut d = Disputes::new();
    let admin = d.admin(false);
    let ix = ix(
        outcomia::accounts::SetMarketDisputeWindow {
            admin: admin.pubkey(),
            admin_record: pda(&[ADMIN_SEED, admin.pubkey().as_ref()]),
            market: market(),
            dispute_config: pda(&[DISPUTE_CONFIG_SEED]),
            dispute: record_pda(),
            system_program: system_program::ID,
        },
        outcomia::instruction::SetMarketDisputeWindow {
            window_seconds: 900,
        },
    );
    d.f.fails(&admin, ix, "ConstraintSeeds");
}
