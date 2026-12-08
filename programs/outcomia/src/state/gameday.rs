//! Funded GameDay entries backed by the existing shared collateral vault.
use anchor_lang::prelude::*;

pub const GAMEDAY_FIXTURE_SEED: &[u8] = b"gameday_fixture";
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
    pub roster_hash: [u8; 32],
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
    pub bump: u8,
}
