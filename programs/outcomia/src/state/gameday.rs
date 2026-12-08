//! Funded GameDay entries backed by the existing shared collateral vault.
use super::{PredictionFallback, PredictionProposal, PredictionResolution, PredictionStatus};
use crate::resolution::ResolutionMarket;
use anchor_lang::prelude::*;

pub const GAMEDAY_FIXTURE_SEED: &[u8] = b"gameday_fixture";
pub const GAMEDAY_MATCH_SEED: &[u8] = b"gameday_match";
pub const GAMEDAY_DRAW_SECONDS: i64 = 15 * 60;
pub const GAMEDAY_REVIEW_SECONDS: u64 = 15 * 60;
pub const GAMEDAY_RESULT_TIMEOUT: i64 = 7 * 24 * 60 * 60;
pub const GAMEDAY_ENTRY_SEED: &[u8] = b"gameday_entry";

#[derive(AnchorSerialize, AnchorDeserialize, InitSpace, Clone, Copy, Debug, PartialEq, Eq)]
pub enum GameDayTier {
    Ten,
    Fifty,
    Hundred,
}

impl GameDayTier {
    /// Configured USDC collateral has six decimals. $10 locks 10,000,000 atoms.
    pub const fn stake_atoms(self) -> u64 {
        match self {
            Self::Ten => 10_000_000,
            Self::Fifty => 50_000_000,
            Self::Hundred => 100_000_000,
        }
    }
}

/// Pins the confirmed roster and the published rules to the fixture identifier.
#[account]
#[derive(InitSpace)]
pub struct GameDayFixture {
    pub fixture_id: [u8; 32],
    pub mint: Pubkey,
    pub kickoff: i64,
    pub operator: Pubkey,
    pub roster_hash: [u8; 32],
    /// The 22 roster slots, partitioned by GK, DEF, MID and FWD.
    pub positions: [u32; 4],
    pub rules_hash: [u8; 32],
    /// Share of the combined stakes charged on a decisive result.
    pub winner_fee_bps: u16,
    pub bump: u8,
}

/// One funded entry per wallet per fixture, regardless of tier.
#[account]
#[derive(InitSpace)]
pub struct GameDayEntry {
    pub fixture: Pubkey,
    pub owner: Pubkey,
    pub tier: GameDayTier,
    /// Digest of the canonical XI and captain. The indexer checks the reveal.
    pub lineup_hash: [u8; 32],
    pub lineup: u32,
    pub captain: u8,
    /// A targeted invitation can only be accepted by this wallet.
    pub invitee: Option<Pubkey>,
    /// Permission to enter the operator's kickoff draw.
    pub auto_match: bool,
    pub matchup: Option<Pubkey>,
    pub refunded: bool,
    pub bump: u8,
}

/// Two locked prediction positions for one paired contest. YES denotes team A
/// and NO denotes team B. Invalid is the full-refund result.
#[account]
#[derive(InitSpace)]
pub struct GameDayMatch {
    pub fixture: Pubkey,
    pub left: Pubkey,
    pub right: Pubkey,
    pub tier: GameDayTier,
    pub kickoff: i64,
    pub resolver: Pubkey,
    pub fallback: PredictionFallback,
    pub phase: super::PredictionResolutionPhase,
    pub status: PredictionStatus,
    pub proposal: Option<PredictionProposal>,
    pub final_outcome: Option<PredictionResolution>,
    pub accrued_fee: u64,
    pub bump: u8,
}

impl ResolutionMarket for GameDayMatch {
    type Outcome = PredictionResolution;
    const INVALID: Self::Outcome = PredictionResolution::Invalid;

    fn close_ts(&self) -> i64 {
        self.kickoff
    }
    fn earliest_resolution_ts(&self) -> Option<i64> {
        Some(self.kickoff.saturating_add(90 * 60))
    }
    fn resolver(&self) -> Pubkey {
        self.resolver
    }
    fn fallback(&self) -> Option<&PredictionFallback> {
        Some(&self.fallback)
    }
    fn resolution_delay_seconds(&self) -> u64 {
        GAMEDAY_REVIEW_SECONDS
    }
    fn resolution_phase(&self) -> super::PredictionResolutionPhase {
        self.phase
    }
    fn set_resolution_phase(&mut self, phase: super::PredictionResolutionPhase) {
        self.phase = phase;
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
