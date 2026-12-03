//! Protocol initialization and administrator-governance events.

use anchor_lang::prelude::*;

use crate::state::AdminStatus;

/// Records creation of the singleton governance configuration and the
/// deployer's initial active administrator record.
#[event]
#[derive(Debug, PartialEq, Eq)]
pub struct ProtocolInitializedEvent {
    pub protocol_config: Pubkey,
    pub super_admin: Pubkey,
    pub admin_record: Pubkey,
}

/// Records creation of an independently addressable administrator record.
#[event]
#[derive(Debug, PartialEq, Eq)]
pub struct AdminAddedEvent {
    pub admin_record: Pubkey,
    pub authority: Pubkey,
    pub added_by: Pubkey,
}

/// Records a reversible administrator enable or disable transition.
#[event]
#[derive(Debug, PartialEq, Eq)]
pub struct AdminStatusChangedEvent {
    pub admin_record: Pubkey,
    pub authority: Pubkey,
    pub changed_by: Pubkey,
    pub status: AdminStatus,
}

/// Records permanent closure of a previously disabled administrator record.
#[event]
#[derive(Debug, PartialEq, Eq)]
pub struct AdminRemovedEvent {
    pub admin_record: Pubkey,
    pub authority: Pubkey,
    pub removed_by: Pubkey,
}

/// The super admin proposed handing the role to `new_super_admin`.
#[event]
#[derive(Debug, PartialEq, Eq)]
pub struct SuperAdminTransferProposedEvent {
    pub protocol_config: Pubkey,
    pub super_admin: Pubkey,
    pub new_super_admin: Pubkey,
}

/// The super admin cancelled a pending handover.
#[event]
#[derive(Debug, PartialEq, Eq)]
pub struct SuperAdminTransferCancelledEvent {
    pub protocol_config: Pubkey,
    pub super_admin: Pubkey,
    pub new_super_admin: Pubkey,
}

/// The proposed wallet accepted and is now the super admin.
#[event]
#[derive(Debug, PartialEq, Eq)]
pub struct SuperAdminTransferredEvent {
    pub protocol_config: Pubkey,
    pub previous_super_admin: Pubkey,
    pub new_super_admin: Pubkey,
}

/// The super admin added a collateral token, or changed its label or whether it is allowed.
#[event]
#[derive(Debug, PartialEq, Eq)]
pub struct CollateralMintSetEvent {
    pub mint: Pubkey,
    pub symbol: String,
    pub enabled: bool,
    pub super_admin: Pubkey,
}

/// Records a global taker-fee policy change made by the super-admin.
#[event]
#[derive(Debug, PartialEq, Eq)]
pub struct TakerFeeUpdatedEvent {
    pub protocol_config: Pubkey,
    pub super_admin: Pubkey,
    pub previous_taker_fee_bps: u16,
    pub new_taker_fee_bps: u16,
}
