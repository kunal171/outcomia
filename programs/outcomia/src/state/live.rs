//! GameDay live accounts: bot keys and the markets they may run.

use anchor_lang::prelude::*;

/// A key, usually a match-feed bot, that may pause, clear, reopen and settle
/// live markets. Added and removed by active admins.
///
/// PDA: ["live_operator", operator].
#[account]
#[derive(InitSpace)]
pub struct LiveOperator {
    pub operator: Pubkey,
    pub added_by: Pubkey,
    pub bump: u8,
}

/// Marks one public binary market as part of a live match. Its resolver
/// registers it, which lets admins and live operators settle it before its
/// close time.
///
/// PDA: ["live_market", market].
#[account]
#[derive(InitSpace)]
pub struct LiveMarket {
    pub market: Pubkey,
    /// The match's id at the live data provider (an API-Football fixture id).
    pub fixture_id: u64,
    pub registered_by: Pubkey,
    pub bump: u8,
}
