//! GameDay live market events.
use crate::state::{PredictionResolution, PredictionStatus};
use anchor_lang::prelude::*;

/// An admin added (`active`) or removed a live operator key.
#[event]
#[derive(Debug, PartialEq, Eq)]
pub struct LiveOperatorChangedEvent {
    pub operator: Pubkey,
    pub admin: Pubkey,
    pub active: bool,
}

/// A market's resolver made it a live market of one fixture.
#[event]
#[derive(Debug, PartialEq, Eq)]
pub struct LivePredictionRegisteredEvent {
    pub market: Pubkey,
    pub fixture_id: u64,
    pub admin: Pubkey,
    pub dispute_window_seconds: u64,
}

/// A live market was paused (Frozen) or reopened (Open).
#[event]
#[derive(Debug, PartialEq, Eq)]
pub struct LivePredictionStatusEvent {
    pub market: Pubkey,
    pub operator: Pubkey,
    pub status: PredictionStatus,
}

/// A paused live market's resting order went back to its owner.
#[event]
#[derive(Debug, PartialEq, Eq)]
pub struct LiveOrderCanceledEvent {
    pub market: Pubkey,
    pub order: Pubkey,
    pub owner: Pubkey,
    pub operator: Pubkey,
}

/// A live market's result was proposed (or corrected) during or after the match.
#[event]
#[derive(Debug, PartialEq, Eq)]
pub struct LivePredictionSettledEvent {
    pub market: Pubkey,
    pub operator: Pubkey,
    pub outcome: PredictionResolution,
    pub correction: bool,
}
