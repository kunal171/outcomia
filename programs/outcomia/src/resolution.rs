//! Resolution lifecycle shared by binary and multi-outcome prediction markets.
//!
//! Both market families publish the same schedule (trading cutoff, earliest
//! resolution time, review delay and optional fallback) and move through the
//! same states. Only their outcome type and storage layout differ, so these
//! rules are written once against [`ResolutionMarket`].
//!
//! Resolution changes the payout schedule; it never moves customer funds.
//! Only the published resolver, while an active admin, may propose or correct
//! (the admin check lives in each instruction's account constraints).
//! Finalization is permissionless, so revoking an admin cannot trap an already
//! proposed payout, and a fallback cannot replace a valid primary proposal.
use anchor_lang::prelude::*;

use crate::{
    constants::{
        MAX_FALLBACK_PERIOD_SECONDS, MAX_RESOLUTION_DELAY_SECONDS, STRANDED_MARKET_SECONDS,
    },
    errors::{prediction, shared},
    state::{
        MultiOutcomeMarket, MultiOutcomeResolution, PredictionFallback, PredictionMarket,
        PredictionResolution, PredictionResolutionPhase, PredictionStatus,
        PREDICTION_URI_MAX_LENGTH,
    },
};

/// Read/write view of the resolution fields of one market family.
pub trait ResolutionMarket {
    /// Final result stored by this market family.
    type Outcome: Copy;
    /// Result applied when a configured fallback deadline passes unproposed.
    const INVALID: Self::Outcome;

    fn close_ts(&self) -> i64;
    fn earliest_resolution_ts(&self) -> Option<i64>;
    fn resolver(&self) -> Pubkey;
    fn fallback(&self) -> Option<&PredictionFallback>;
    fn resolution_delay_seconds(&self) -> u64;
    fn resolution_phase(&self) -> PredictionResolutionPhase;
    fn set_resolution_phase(&mut self, phase: PredictionResolutionPhase);
    fn status(&self) -> PredictionStatus;
    fn set_status(&mut self, status: PredictionStatus);
    /// Pending proposal as `(outcome, proposed_at)`, if one is stored.
    fn proposal(&self) -> Option<(Self::Outcome, i64)>;
    fn final_outcome(&self) -> Option<Self::Outcome>;
    fn set_final_outcome(&mut self, outcome: Self::Outcome);
}

/// Checks the resolver's published proposal window; an early freeze cannot accelerate it.
/// # Inputs
/// Market, signer key and current Unix seconds.
/// # Errors
/// Trading/earliest time not reached, expired window, or caller not the current resolver.
/// # Returns
/// Success only inside the active resolver's exclusive proposal/correction window.
pub fn resolver_window<M: ResolutionMarket>(m: &M, signer: Pubkey, now: i64) -> Result<()> {
    require!(
        now >= m.close_ts() && now >= m.earliest_resolution_ts().unwrap_or(m.close_ts()),
        shared::PredictionResolutionUnavailable
    );
    let expected = match m.resolution_phase() {
        PredictionResolutionPhase::Primary => {
            if let Some(f) = m.fallback() {
                require!(now < f.available_ts, shared::PredictionFallbackUnavailable);
            }
            m.resolver()
        }
        PredictionResolutionPhase::Fallback => {
            let f = m.fallback().ok_or(shared::PredictionFallbackUnavailable)?;
            require!(
                now >= f.available_ts && f.deadline_ts.is_none_or(|end| now < end),
                shared::PredictionFallbackUnavailable
            );
            f.resolver
        }
    };
    require_keys_eq!(expected, signer, shared::UnauthorizedPredictionResolver);
    Ok(())
}

/// Computes the exact maturity without truncating a large unsigned delay.
/// # Inputs
/// Stored proposal and agreed delay seconds.
/// # Errors
/// Missing proposal, or timestamp conversion/addition overflow.
/// # Returns
/// First second when correction stops and permissionless finalization starts.
pub fn maturity<M: ResolutionMarket>(m: &M) -> Result<i64> {
    let (_, proposed_at) = m.proposal().ok_or(shared::PredictionProposalUnavailable)?;
    proposed_at
        .checked_add(
            i64::try_from(m.resolution_delay_seconds())
                .map_err(|_| error!(prediction::PredictionTimestampOverflow))?,
        )
        .ok_or_else(|| error!(prediction::PredictionTimestampOverflow))
}

/// Review delays after the current resolver phase begins during which that
/// resolver may still correct a proposal.
pub const CORRECTION_WINDOW_DELAYS: u64 = 2;

/// Last instant (exclusive) at which the current resolver may correct.
///
/// Each correction restarts the review delay, so without a bound a resolver
/// could keep a market from finalizing forever. The window is anchored at the
/// start of the current resolver's phase: the earliest resolution time for the
/// primary, fallback availability for the fallback. It is derived only from
/// immutable terms, so deployed markets need no layout change. A proposal can
/// therefore mature no later than `correction_deadline + delay`.
///
/// Example: earliest 1,100 and delay 50 give a primary deadline of 1,200; a
/// proposal at 1,180 is correctable until 1,199 and matures by 1,250.
///
/// # Returns
/// The deadline in Unix seconds; saturates rather than failing for huge delays.
pub fn correction_deadline<M: ResolutionMarket>(m: &M) -> i64 {
    let start = match (m.resolution_phase(), m.fallback()) {
        (PredictionResolutionPhase::Fallback, Some(f)) => f.available_ts,
        _ => m.earliest_resolution_ts().unwrap_or(m.close_ts()),
    };
    let window = m
        .resolution_delay_seconds()
        .saturating_mul(CORRECTION_WINDOW_DELAYS);
    start.saturating_add(i64::try_from(window).unwrap_or(i64::MAX))
}

/// Checks that the market's lifecycle state accepts a new proposal or a correction.
/// # Inputs
/// Market, current Unix seconds and whether this replaces a pending proposal.
/// # Errors
/// Already final, correcting without a pending/immature proposal, correcting
/// after the phase's correction deadline, or proposing twice.
/// # Returns
/// Success when the caller may store a (replacement) proposal.
pub fn check_proposal_state<M: ResolutionMarket>(m: &M, now: i64, correction: bool) -> Result<()> {
    require!(
        m.final_outcome().is_none(),
        shared::PredictionProposalUnavailable
    );
    if correction {
        require!(
            m.status() == PredictionStatus::Proposed && now < maturity(m)?,
            shared::PredictionProposalUnavailable
        );
        require!(
            now < correction_deadline(m),
            shared::PredictionCorrectionWindowClosed
        );
    } else {
        require!(
            matches!(
                m.status(),
                PredictionStatus::Open | PredictionStatus::Frozen
            ) && m.proposal().is_none(),
            shared::PredictionProposalUnavailable
        );
    }
    Ok(())
}

/// Validates a bounded `ar://` or `https://` evidence URI and a nonzero digest.
/// # Errors
/// `InvalidPredictionEvidence` for an oversized, non-graphic, unsupported or
/// empty URI, or an all-zero hash.
pub fn validate_evidence(evidence_uri: &str, evidence_hash: &[u8; 32]) -> Result<()> {
    let target = evidence_uri
        .strip_prefix("ar://")
        .or_else(|| evidence_uri.strip_prefix("https://"));
    require!(
        evidence_uri.len() <= PREDICTION_URI_MAX_LENGTH
            && evidence_uri.bytes().all(|b| b.is_ascii_graphic())
            && target.is_some_and(|s| !s.is_empty())
            && *evidence_hash != [0; 32],
        shared::InvalidPredictionEvidence
    );
    Ok(())
}

/// First second the pending proposal may be finalized under a dispute
/// record: after both the review delay and the dispute window.
/// # Errors
/// Missing proposal, or timestamp overflow.
pub fn dispute_window_end<M: ResolutionMarket>(m: &M, window_seconds: u64) -> Result<i64> {
    let (_, proposed_at) = m.proposal().ok_or(shared::PredictionProposalUnavailable)?;
    let window = i64::try_from(window_seconds)
        .map_err(|_| error!(prediction::PredictionTimestampOverflow))?;
    Ok(maturity(m)?.max(
        proposed_at
            .checked_add(window)
            .ok_or_else(|| error!(prediction::PredictionTimestampOverflow))?,
    ))
}

/// Finalization limits from a market's dispute record, if it has one.
/// Markets proposed before disputes existed have none and keep the old rule.
pub struct DisputeGate {
    pub window_seconds: u64,
    pub open: bool,
}

/// Checks that a new market's schedule ends by itself: a bounded review delay
/// and, unless club admins resolve it, a fallback that starts and ends soon. If
/// nobody proposes, the fallback's deadline lets anyone finalize Invalid.
/// # Errors
/// `PredictionScheduleUnbounded`. Ordering and overflow are checked elsewhere.
pub fn require_bounded_schedule(
    earliest: i64,
    delay_seconds: u64,
    fallback: Option<&PredictionFallback>,
    club_market: bool,
) -> Result<()> {
    let within = |from: i64, to: i64| to.saturating_sub(from) <= MAX_FALLBACK_PERIOD_SECONDS;
    let bounded = match fallback {
        Some(f) => {
            within(earliest, f.available_ts)
                && f.deadline_ts.is_some_and(|end| within(f.available_ts, end))
        }
        None => club_market,
    };
    require!(
        bounded && delay_seconds <= MAX_RESOLUTION_DELAY_SECONDS,
        prediction::PredictionScheduleUnbounded
    );
    Ok(())
}

/// Voids a market that nobody proposed an outcome for, long after it could
/// have been resolved. Caller checks who may do this.
/// # Errors
/// A proposal or result exists, the market never opened, or it is too early.
/// The period runs from the published resolution time, not the trading cutoff,
/// and from the fallback's start if that is later.
pub fn void_stranded<M: ResolutionMarket>(m: &mut M, now: i64) -> Result<()> {
    let start = m
        .earliest_resolution_ts()
        .unwrap_or(m.close_ts())
        .max(m.close_ts())
        .max(m.fallback().map_or(i64::MIN, |f| f.available_ts));
    require!(
        matches!(
            m.status(),
            PredictionStatus::Open | PredictionStatus::Frozen
        ) && m.proposal().is_none()
            && m.final_outcome().is_none()
            && now >= start.saturating_add(STRANDED_MARKET_SECONDS),
        prediction::PredictionMarketNotStranded
    );
    m.set_final_outcome(M::INVALID);
    m.set_status(PredictionStatus::Resolved);
    Ok(())
}

/// Moves a market with a freshly stored proposal into the Proposed state.
/// # Errors
/// Timestamp overflow: an unrepresentable maturity is rejected before the
/// proposal is persisted, because the whole instruction rolls back.
pub fn mark_proposed<M: ResolutionMarket>(m: &mut M) -> Result<()> {
    maturity(m)?;
    m.set_status(PredictionStatus::Proposed);
    Ok(())
}

/// Advances a published clock without choosing an arbitrary outcome.
/// # Inputs
/// Market, action (0 freeze at cutoff, 1 activate fallback, 2 finalize mature
/// proposal, 3 finalize the precommitted Invalid timeout), current Unix seconds
/// and the market's dispute limits, if it has a dispute record.
/// # Errors
/// Already final, wrong phase/status, missing proposal/fallback, immature delay,
/// missing/early deadline, an open dispute or an unfinished dispute window.
/// # Returns
/// One monotonic lifecycle transition; no SPL transfer and no admin override.
pub fn advance<M: ResolutionMarket>(
    m: &mut M,
    action: u8,
    now: i64,
    dispute: Option<DisputeGate>,
) -> Result<()> {
    require!(
        m.final_outcome().is_none(),
        shared::PredictionResolutionUnavailable
    );
    match action {
        0 => {
            require!(
                m.status() == PredictionStatus::Open && now >= m.close_ts(),
                shared::PredictionResolutionUnavailable
            );
            m.set_status(PredictionStatus::Frozen);
        }
        1 => {
            let f = m.fallback().ok_or(shared::PredictionFallbackUnavailable)?;
            require!(
                matches!(
                    m.status(),
                    PredictionStatus::Open | PredictionStatus::Frozen
                ) && m.proposal().is_none()
                    && m.resolution_phase() == PredictionResolutionPhase::Primary
                    && now >= f.available_ts
                    && f.deadline_ts.is_none_or(|end| now < end),
                shared::PredictionFallbackUnavailable
            );
            m.set_status(PredictionStatus::Frozen);
            m.set_resolution_phase(PredictionResolutionPhase::Fallback);
        }
        2 => {
            require!(
                m.status() == PredictionStatus::Proposed && now >= maturity(m)?,
                shared::PredictionProposalUnavailable
            );
            if let Some(gate) = dispute {
                require!(!gate.open, crate::errors::dispute::DisputeOpen);
                require!(
                    now >= dispute_window_end(m, gate.window_seconds)?,
                    crate::errors::dispute::DisputeWindowOpen
                );
            }
            let (outcome, _) = m.proposal().ok_or(shared::PredictionProposalUnavailable)?;
            m.set_final_outcome(outcome);
            m.set_status(PredictionStatus::Resolved);
        }
        3 => {
            let end = m
                .fallback()
                .and_then(|f| f.deadline_ts)
                .ok_or(shared::PredictionFallbackUnavailable)?;
            require!(
                matches!(
                    m.status(),
                    PredictionStatus::Open | PredictionStatus::Frozen
                ) && m.proposal().is_none()
                    && now >= end,
                shared::PredictionFallbackUnavailable
            );
            m.set_resolution_phase(PredictionResolutionPhase::Fallback);
            m.set_final_outcome(M::INVALID);
            m.set_status(PredictionStatus::Resolved);
        }
        _ => return err!(shared::PredictionResolutionUnavailable),
    }
    Ok(())
}

impl ResolutionMarket for PredictionMarket {
    type Outcome = PredictionResolution;
    const INVALID: Self::Outcome = PredictionResolution::Invalid;

    fn close_ts(&self) -> i64 {
        self.close_ts
    }
    fn earliest_resolution_ts(&self) -> Option<i64> {
        self.earliest_resolution_ts
    }
    fn resolver(&self) -> Pubkey {
        self.resolver
    }
    fn fallback(&self) -> Option<&PredictionFallback> {
        self.fallback.as_ref()
    }
    fn resolution_delay_seconds(&self) -> u64 {
        self.resolution_delay_seconds
    }
    fn resolution_phase(&self) -> PredictionResolutionPhase {
        self.resolution_phase
    }
    fn set_resolution_phase(&mut self, phase: PredictionResolutionPhase) {
        self.resolution_phase = phase;
    }
    fn status(&self) -> PredictionStatus {
        self.status
    }
    fn set_status(&mut self, status: PredictionStatus) {
        self.status = status;
    }
    fn proposal(&self) -> Option<(Self::Outcome, i64)> {
        self.proposal.as_ref().map(|p| (p.outcome, p.proposed_at))
    }
    fn final_outcome(&self) -> Option<Self::Outcome> {
        self.final_outcome
    }
    fn set_final_outcome(&mut self, outcome: Self::Outcome) {
        self.final_outcome = Some(outcome);
    }
}

impl ResolutionMarket for MultiOutcomeMarket {
    type Outcome = MultiOutcomeResolution;
    const INVALID: Self::Outcome = MultiOutcomeResolution::Invalid;

    fn close_ts(&self) -> i64 {
        self.terms.close_ts
    }
    fn earliest_resolution_ts(&self) -> Option<i64> {
        self.terms.earliest_resolution_ts
    }
    fn resolver(&self) -> Pubkey {
        self.terms.resolver
    }
    fn fallback(&self) -> Option<&PredictionFallback> {
        self.terms.fallback.as_ref()
    }
    fn resolution_delay_seconds(&self) -> u64 {
        self.terms.resolution_delay_seconds
    }
    fn resolution_phase(&self) -> PredictionResolutionPhase {
        self.resolution_phase
    }
    fn set_resolution_phase(&mut self, phase: PredictionResolutionPhase) {
        self.resolution_phase = phase;
    }
    fn status(&self) -> PredictionStatus {
        self.status
    }
    fn set_status(&mut self, status: PredictionStatus) {
        self.status = status;
    }
    fn proposal(&self) -> Option<(Self::Outcome, i64)> {
        self.proposal.as_ref().map(|p| (p.outcome, p.proposed_at))
    }
    fn final_outcome(&self) -> Option<Self::Outcome> {
        self.final_outcome
    }
    fn set_final_outcome(&mut self, outcome: Self::Outcome) {
        self.final_outcome = Some(outcome);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::state::{
        MultiOutcomeProposal, MultiOutcomeTerms, OutcomeId, PredictionProposal,
        MULTI_OUTCOME_CAPACITY,
    };

    const CLOSE: i64 = 1_000;
    const EARLIEST: i64 = 1_100;
    const DELAY: u64 = 50;
    const AVAILABLE: i64 = 2_000;
    const DEADLINE: i64 = 3_000;

    fn primary() -> Pubkey {
        Pubkey::new_from_array([1; 32])
    }
    fn backup() -> Pubkey {
        Pubkey::new_from_array([2; 32])
    }
    fn fallback(deadline: Option<i64>) -> PredictionFallback {
        PredictionFallback {
            resolver: backup(),
            available_ts: AVAILABLE,
            deadline_ts: deadline,
        }
    }

    /// Test adapter: builds a fresh market and stores a proposal in it.
    trait Fixture: ResolutionMarket + Sized {
        fn build(fallback: Option<PredictionFallback>) -> Self;
        fn propose(&mut self, outcome: Self::Outcome, at: i64);
        fn sample() -> Self::Outcome;
    }

    impl Fixture for PredictionMarket {
        fn build(fallback: Option<PredictionFallback>) -> Self {
            PredictionMarket {
                market_id: [7; 32],
                authority: primary(),
                resolver: primary(),
                fallback,
                collateral_mint: Pubkey::default(),
                collateral_vault: Pubkey::default(),
                metadata: Pubkey::default(),
                question_hash: [1; 32],
                rules_hash: [1; 32],
                rules_uri: "ar://rules".into(),
                close_ts: CLOSE,
                earliest_resolution_ts: Some(EARLIEST),
                resolution_delay_seconds: DELAY,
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
                bump: 255,
            }
        }
        fn propose(&mut self, outcome: Self::Outcome, at: i64) {
            self.proposal = Some(PredictionProposal {
                outcome,
                proposed_at: at,
                evidence_uri: "ar://evidence".into(),
                evidence_hash: [9; 32],
            });
            self.status = PredictionStatus::Proposed;
        }
        fn sample() -> Self::Outcome {
            PredictionResolution::No
        }
    }

    impl Fixture for MultiOutcomeMarket {
        fn build(fallback: Option<PredictionFallback>) -> Self {
            MultiOutcomeMarket {
                market_id: [7; 32],
                authority: primary(),
                collateral_mint: Pubkey::default(),
                collateral_vault: Pubkey::default(),
                metadata: Pubkey::default(),
                terms: MultiOutcomeTerms {
                    resolver: primary(),
                    fallback,
                    outcome_labels: vec!["A".into(), "B".into(), "C".into()],
                    question_hash: [1; 32],
                    rules_hash: [1; 32],
                    rules_uri: "ar://rules".into(),
                    close_ts: CLOSE,
                    earliest_resolution_ts: Some(EARLIEST),
                    resolution_delay_seconds: DELAY,
                    payout_per_contract: 1_000_000,
                    price_tick: 10_000,
                    quantity_lot: 3,
                },
                resolution_phase: PredictionResolutionPhase::Primary,
                status: PredictionStatus::Open,
                proposal: None,
                final_outcome: None,
                supplies: [0; MULTI_OUTCOME_CAPACITY],
                backing_reserve: 0,
                open_order_count: 0,
                bump: 255,
            }
        }
        fn propose(&mut self, outcome: Self::Outcome, at: i64) {
            self.proposal = Some(MultiOutcomeProposal {
                outcome,
                proposed_at: at,
                evidence_uri: "ar://evidence".into(),
                evidence_hash: [9; 32],
            });
            self.status = PredictionStatus::Proposed;
        }
        fn sample() -> Self::Outcome {
            MultiOutcomeResolution::Winner(OutcomeId::new(2, 3).unwrap())
        }
    }

    fn resolver_window_respects_schedule<M: Fixture>() {
        let no_fallback = M::build(None);
        assert!(resolver_window(&no_fallback, primary(), CLOSE).is_err()); // before earliest
        assert!(resolver_window(&no_fallback, primary(), EARLIEST).is_ok());
        assert!(resolver_window(&no_fallback, primary(), i64::MAX).is_ok()); // no end
        assert!(resolver_window(&no_fallback, backup(), EARLIEST).is_err());

        let mut m = M::build(Some(fallback(Some(DEADLINE))));
        assert!(resolver_window(&m, primary(), AVAILABLE - 1).is_ok());
        assert!(resolver_window(&m, primary(), AVAILABLE).is_err()); // primary ends
        m.set_resolution_phase(PredictionResolutionPhase::Fallback);
        assert!(resolver_window(&m, backup(), AVAILABLE - 1).is_err());
        assert!(resolver_window(&m, backup(), AVAILABLE).is_ok());
        assert!(resolver_window(&m, primary(), AVAILABLE).is_err());
        assert!(resolver_window(&m, backup(), DEADLINE).is_err()); // exclusive
    }

    fn proposal_state_allows_one_proposal_and_timely_corrections<M: Fixture>() {
        let mut m = M::build(None);
        assert!(check_proposal_state(&m, EARLIEST, false).is_ok());
        assert!(check_proposal_state(&m, EARLIEST, true).is_err()); // nothing to correct
        m.propose(M::sample(), EARLIEST);
        let mature = EARLIEST + DELAY as i64;
        assert_eq!(maturity(&m).unwrap(), mature);
        assert!(check_proposal_state(&m, EARLIEST, false).is_err()); // no second proposal
        assert!(check_proposal_state(&m, mature - 1, true).is_ok());
        assert!(check_proposal_state(&m, mature, true).is_err()); // matured
    }

    fn advance_follows_the_published_clock<M: Fixture>()
    where
        M::Outcome: PartialEq + core::fmt::Debug,
    {
        // 0: freeze only at the cutoff.
        let mut m = M::build(None);
        assert!(advance(&mut m, 0, CLOSE - 1, None).is_err());
        advance(&mut m, 0, CLOSE, None).unwrap();
        assert_eq!(m.status(), PredictionStatus::Frozen);

        // 2: finalize exactly the proposed outcome, only at maturity.
        m.propose(M::sample(), EARLIEST);
        let mature = EARLIEST + DELAY as i64;
        assert!(advance(&mut m, 2, mature - 1, None).is_err());
        // A dispute record holds finalization for its window and while open.
        let gate = |window, open| {
            Some(DisputeGate {
                window_seconds: window,
                open,
            })
        };
        let (_, proposed_at) = m.proposal().unwrap();
        let end = proposed_at + 1_000_000;
        assert!(end > mature);
        assert!(advance(&mut m, 2, end - 1, gate(1_000_000, false)).is_err());
        assert!(advance(&mut m, 2, end, gate(1_000_000, true)).is_err());
        // A window shorter than the review delay changes nothing.
        assert!(advance(&mut m, 2, mature - 1, gate(1, false)).is_err());
        advance(&mut m, 2, mature, None).unwrap();
        assert_eq!(m.final_outcome(), Some(M::sample()));
        assert_eq!(m.status(), PredictionStatus::Resolved);
        for action in 0..=3 {
            assert!(advance(&mut m, action, i64::MAX, None).is_err()); // final is final
        }

        // 1: activate fallback inside its window.
        let mut m = M::build(Some(fallback(Some(DEADLINE))));
        assert!(advance(&mut m, 1, AVAILABLE - 1, None).is_err());
        advance(&mut m, 1, AVAILABLE, None).unwrap();
        assert_eq!(m.resolution_phase(), PredictionResolutionPhase::Fallback);
        assert!(advance(&mut m, 1, AVAILABLE, None).is_err()); // once only

        // 3: Invalid after an unproposed deadline, never over a proposal.
        let mut m = M::build(Some(fallback(Some(DEADLINE))));
        assert!(advance(&mut m, 3, DEADLINE - 1, None).is_err());
        advance(&mut m, 3, DEADLINE, None).unwrap();
        assert_eq!(m.final_outcome(), Some(M::INVALID));
        let mut m = M::build(Some(fallback(Some(DEADLINE))));
        m.propose(M::sample(), EARLIEST);
        assert!(advance(&mut m, 3, DEADLINE, None).is_err());
        let mut m = M::build(Some(fallback(None)));
        assert!(advance(&mut m, 3, i64::MAX, None).is_err()); // no deadline, no timeout

        assert!(advance(&mut M::build(None), 4, i64::MAX, None).is_err());
    }

    fn corrections_stop_at_the_phase_deadline<M: Fixture>() {
        // Primary: window starts at the earliest resolution time.
        let primary_deadline = EARLIEST + 2 * DELAY as i64;
        let mut m = M::build(None);
        assert_eq!(correction_deadline(&m), primary_deadline);
        m.propose(M::sample(), primary_deadline - 20); // matures after the deadline
        assert!(check_proposal_state(&m, primary_deadline - 1, true).is_ok());
        assert!(check_proposal_state(&m, primary_deadline, true).is_err());

        // Fallback: window restarts at fallback availability.
        let fallback_deadline = AVAILABLE + 2 * DELAY as i64;
        let mut m = M::build(Some(fallback(None)));
        m.set_resolution_phase(PredictionResolutionPhase::Fallback);
        assert_eq!(correction_deadline(&m), fallback_deadline);
        m.propose(M::sample(), fallback_deadline - 10);
        assert!(check_proposal_state(&m, fallback_deadline - 1, true).is_ok());
        assert!(check_proposal_state(&m, fallback_deadline, true).is_err());
    }

    fn a_stalling_resolver_is_cut_off<M: Fixture>() {
        // Re-correct one second before each maturity for as long as allowed.
        let mut m = M::build(None);
        let mut at = EARLIEST;
        m.propose(M::sample(), at);
        let mut corrections = 0;
        loop {
            let next = maturity(&m).unwrap() - 1;
            if check_proposal_state(&m, next, true).is_err() {
                break;
            }
            at = next;
            m.propose(M::sample(), at);
            corrections += 1;
            assert!(corrections < 10, "corrections were not bounded");
        }
        let mature = maturity(&m).unwrap();
        assert!(mature <= correction_deadline(&m) + DELAY as i64);
        advance(&mut m, 2, mature, None).unwrap();
        assert_eq!(m.status(), PredictionStatus::Resolved);
    }

    #[test]
    fn huge_delays_saturate_the_correction_deadline() {
        let mut m = PredictionMarket::build(None);
        m.resolution_delay_seconds = u64::MAX;
        assert_eq!(correction_deadline(&m), i64::MAX);
    }

    fn stranded_markets_wait_for_the_whole_period<M: Fixture>() {
        // From the earliest resolution, which is later than the cutoff.
        for (fallback, start) in [(None, EARLIEST), (Some(fallback(None)), AVAILABLE)] {
            let at = start + STRANDED_MARKET_SECONDS;
            let build = || M::build(fallback.clone());
            assert!(void_stranded(&mut build(), at - 1).is_err());
            for status in [PredictionStatus::Open, PredictionStatus::Frozen] {
                let mut m = build();
                m.set_status(status);
                assert!(void_stranded(&mut m, at).is_ok());
                assert_eq!(m.status(), PredictionStatus::Resolved);
                assert!(m.final_outcome().is_some());
                assert!(void_stranded(&mut m, at).is_err());
            }
            let mut draft = build();
            draft.set_status(PredictionStatus::Draft);
            assert!(void_stranded(&mut draft, at).is_err());
            let mut proposed = build();
            proposed.propose(M::sample(), at - 10);
            assert!(void_stranded(&mut proposed, i64::MAX).is_err());
        }
    }

    #[test]
    fn binary_lifecycle() {
        resolver_window_respects_schedule::<PredictionMarket>();
        proposal_state_allows_one_proposal_and_timely_corrections::<PredictionMarket>();
        advance_follows_the_published_clock::<PredictionMarket>();
        corrections_stop_at_the_phase_deadline::<PredictionMarket>();
        a_stalling_resolver_is_cut_off::<PredictionMarket>();
        stranded_markets_wait_for_the_whole_period::<PredictionMarket>();
    }

    #[test]
    fn multi_outcome_lifecycle() {
        resolver_window_respects_schedule::<MultiOutcomeMarket>();
        proposal_state_allows_one_proposal_and_timely_corrections::<MultiOutcomeMarket>();
        advance_follows_the_published_clock::<MultiOutcomeMarket>();
        corrections_stop_at_the_phase_deadline::<MultiOutcomeMarket>();
        a_stalling_resolver_is_cut_off::<MultiOutcomeMarket>();
        stranded_markets_wait_for_the_whole_period::<MultiOutcomeMarket>();
    }

    #[test]
    fn evidence_must_be_bounded_supported_and_hashed() {
        let hash = [9; 32];
        assert!(validate_evidence("ar://tx", &hash).is_ok());
        assert!(validate_evidence("https://example.org/a", &hash).is_ok());
        assert!(validate_evidence("ar://", &hash).is_err());
        assert!(validate_evidence("http://example.org", &hash).is_err());
        assert!(validate_evidence("ar://a b", &hash).is_err());
        assert!(validate_evidence("ar://tx", &[0; 32]).is_err());
        let long = format!("ar://{}", "a".repeat(PREDICTION_URI_MAX_LENGTH));
        assert!(validate_evidence(&long, &hash).is_err());
    }
}
