//! Off-chain representations of Outcomia's serialized Anchor events.
//!
//! Field order and field types must exactly match the corresponding on-chain
//! event declarations. Borsh is positional and does not encode field names.

use borsh::BorshDeserialize;
use serde::Serialize;
use solana_pubkey::Pubkey;

/// Off-chain mirror of the market-creation event emitted by the program.
#[derive(Debug, Clone, PartialEq, Eq, BorshDeserialize, Serialize)]
pub struct MarketInitializedEvent {
    pub market: Pubkey,
    pub market_fees: Pubkey,
    pub authority: Pubkey,
    pub base_mint: Pubkey,
    pub quote_mint: Pubkey,
    pub base_vault: Pubkey,
    pub quote_vault: Pubkey,
    pub price_tick_size: u64,
    pub quantity_lot_size: u64,
}

/// On-chain market lifecycle state.
///
/// Borsh stores fieldless enum variants by their zero-based position. Do not
/// reorder these variants: `Active` is encoded as `0` and `Paused` as `1`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, BorshDeserialize, Serialize)]
pub enum MarketStatus {
    Active,
    Paused,
}

/// Records an authorized pause or unpause transition.
#[derive(Debug, Clone, PartialEq, Eq, BorshDeserialize, Serialize)]
pub struct MarketStatusChangedEvent {
    pub market: Pubkey,
    pub authority: Pubkey,
    pub status: MarketStatus,
}

/// Records successful closure of the market, fee state, and custody vaults.
#[derive(Debug, Clone, PartialEq, Eq, BorshDeserialize, Serialize)]
pub struct MarketClosedEvent {
    pub market: Pubkey,
    pub market_fees: Pubkey,
    pub authority: Pubkey,
    pub base_mint: Pubkey,
    pub quote_mint: Pubkey,
    pub base_vault: Pubkey,
    pub quote_vault: Pubkey,
}

/// On-chain market classification. Variant order mirrors the Anchor program.
#[derive(Debug, Clone, Copy, PartialEq, Eq, BorshDeserialize, Serialize)]
pub enum MarketKind {
    Spot,
    Prediction,
    Other,
}

/// Records the first human-readable identity attached to a market.
#[derive(Debug, Clone, PartialEq, Eq, BorshDeserialize, Serialize)]
pub struct MarketMetadataInitializedEvent {
    pub metadata: Pubkey,
    pub market: Pubkey,
    pub authority: Pubkey,
    pub base_symbol: String,
    pub quote_symbol: String,
    pub display_name: String,
    pub kind: MarketKind,
}

/// Records mutable market-label changes. Classification is intentionally absent.
#[derive(Debug, Clone, PartialEq, Eq, BorshDeserialize, Serialize)]
pub struct MarketMetadataUpdatedEvent {
    pub metadata: Pubkey,
    pub market: Pubkey,
    pub authority: Pubkey,
    pub base_symbol: String,
    pub quote_symbol: String,
    pub display_name: String,
}

/// Records metadata cleanup before its paused market is closed.
#[derive(Debug, Clone, PartialEq, Eq, BorshDeserialize, Serialize)]
pub struct MarketMetadataClosedEvent {
    pub metadata: Pubkey,
    pub market: Pubkey,
    pub authority: Pubkey,
    pub kind: MarketKind,
}

/// Side of a resting order.
///
/// Borsh encodes `Bid` as `0` and `Ask` as `1`. Variant order must remain
/// identical to the on-chain `OrderSide`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, BorshDeserialize, Serialize)]
pub enum OrderSide {
    Bid,
    Ask,
}

/// Records an order entering a price-level FIFO queue.
#[derive(Debug, Clone, PartialEq, Eq, BorshDeserialize, Serialize)]
pub struct OrderPlacedEvent {
    pub market: Pubkey,
    pub order: Pubkey,
    pub order_id: u64,
    pub owner: Pubkey,
    pub side: OrderSide,
    pub price: u64,
    pub quantity: u64,
    pub locked_collateral: u64,
    pub price_level: Pubkey,
}

/// Records owner-authorized cancellation of an open order.
#[derive(Debug, Clone, PartialEq, Eq, BorshDeserialize, Serialize)]
pub struct OrderCanceledEvent {
    pub market: Pubkey,
    pub order: Pubkey,
    pub order_id: u64,
    pub owner: Pubkey,
    pub side: OrderSide,
    pub price: u64,
    pub canceled_quantity: u64,
    pub released_collateral: u64,
    pub price_level: Pubkey,
    pub price_level_closed: bool,
}

/// Records one maker-price execution between a resting maker and an incoming
/// taker.
///
/// Field order must remain identical to the on-chain `FillEvent`. Borsh uses
/// positional encoding, so reordering fields would silently corrupt decoding.
#[derive(Debug, Clone, PartialEq, Eq, BorshDeserialize, Serialize)]
pub struct FillEvent {
    pub market: Pubkey,
    pub maker_order: Pubkey,
    pub maker_order_id: u64,
    pub maker: Pubkey,
    pub taker: Pubkey,
    pub maker_side: OrderSide,
    pub execution_price: u64,
    pub base_quantity: u64,
    pub quote_quantity: u64,
    pub taker_fee_quote: u64,
    pub maker_remaining_quantity: u64,
    pub taker_remaining_quantity: u64,
}

/// Records creation of a trader's canonical per-market internal ledger.
#[derive(Debug, Clone, PartialEq, Eq, BorshDeserialize, Serialize)]
pub struct TraderBalanceInitializedEvent {
    pub market: Pubkey,
    pub owner: Pubkey,
    pub trader_balance: Pubkey,
}

/// Records tokens entering market custody and the corresponding internal
/// free-balance credit.
///
/// `free_balance` is the selected asset's balance after the deposit.
#[derive(Debug, Clone, PartialEq, Eq, BorshDeserialize, Serialize)]
pub struct DepositEvent {
    pub market: Pubkey,
    pub owner: Pubkey,
    pub trader_balance: Pubkey,
    pub mint: Pubkey,
    pub market_vault: Pubkey,
    pub amount: u64,
    pub free_balance: u64,
}

/// Records an internal free-balance debit and the atomic token transfer out of
/// market custody.
///
/// `free_balance` is the selected asset's balance after the withdrawal.
#[derive(Debug, Clone, PartialEq, Eq, BorshDeserialize, Serialize)]
pub struct WithdrawalEvent {
    pub market: Pubkey,
    pub owner: Pubkey,
    pub trader_balance: Pubkey,
    pub mint: Pubkey,
    pub market_vault: Pubkey,
    pub amount: u64,
    pub free_balance: u64,
}

/// On-chain administrator lifecycle state.
///
/// Borsh encodes `Active` as `0` and `Disabled` as `1`. Variant order must
/// remain identical to the on-chain `AdminStatus` declaration.
#[derive(Debug, Clone, Copy, PartialEq, Eq, BorshDeserialize, Serialize)]
pub enum AdminStatus {
    Active,
    Disabled,
}

/// Records creation of protocol governance and the deployer's administrator
/// record.
#[derive(Debug, Clone, PartialEq, Eq, BorshDeserialize, Serialize)]
pub struct ProtocolInitializedEvent {
    pub protocol_config: Pubkey,
    pub super_admin: Pubkey,
    pub admin_record: Pubkey,
}

/// Records creation of an independently addressable administrator record.
#[derive(Debug, Clone, PartialEq, Eq, BorshDeserialize, Serialize)]
pub struct AdminAddedEvent {
    pub admin_record: Pubkey,
    pub authority: Pubkey,
    pub added_by: Pubkey,
}

/// Records a reversible administrator enable or disable transition.
#[derive(Debug, Clone, PartialEq, Eq, BorshDeserialize, Serialize)]
pub struct AdminStatusChangedEvent {
    pub admin_record: Pubkey,
    pub authority: Pubkey,
    pub changed_by: Pubkey,
    pub status: AdminStatus,
}

/// Records permanent closure of a disabled administrator record.
#[derive(Debug, Clone, PartialEq, Eq, BorshDeserialize, Serialize)]
pub struct AdminRemovedEvent {
    pub admin_record: Pubkey,
    pub authority: Pubkey,
    pub removed_by: Pubkey,
}

/// Records a global taker-fee policy change.
#[derive(Debug, Clone, PartialEq, Eq, BorshDeserialize, Serialize)]
pub struct TakerFeeUpdatedEvent {
    pub protocol_config: Pubkey,
    pub super_admin: Pubkey,
    pub previous_taker_fee_bps: u16,
    pub new_taker_fee_bps: u16,
}

/// The super admin proposed handing the role to another wallet.
#[derive(Debug, Clone, PartialEq, Eq, BorshDeserialize, Serialize)]
pub struct SuperAdminTransferProposedEvent {
    pub protocol_config: Pubkey,
    pub super_admin: Pubkey,
    pub new_super_admin: Pubkey,
}

/// The super admin cancelled a pending handover.
#[derive(Debug, Clone, PartialEq, Eq, BorshDeserialize, Serialize)]
pub struct SuperAdminTransferCancelledEvent {
    pub protocol_config: Pubkey,
    pub super_admin: Pubkey,
    pub new_super_admin: Pubkey,
}

/// The proposed wallet accepted and is now the super admin.
#[derive(Debug, Clone, PartialEq, Eq, BorshDeserialize, Serialize)]
pub struct SuperAdminTransferredEvent {
    pub protocol_config: Pubkey,
    pub previous_super_admin: Pubkey,
    pub new_super_admin: Pubkey,
}

/// The super admin listed a collateral token or changed its label or status.
#[derive(Debug, Clone, PartialEq, Eq, BorshDeserialize, Serialize)]
pub struct CollateralMintSetEvent {
    pub mint: Pubkey,
    pub symbol: String,
    pub enabled: bool,
    pub super_admin: Pubkey,
}

/// An admin set a market's dispute window.
#[derive(Debug, Clone, PartialEq, Eq, BorshDeserialize, Serialize)]
pub struct MarketDisputeWindowSetEvent {
    pub market: Pubkey,
    pub window_seconds: u64,
    pub admin: Pubkey,
}

/// A book's earned fees moved to the protocol treasury.
#[derive(Debug, Clone, PartialEq, Eq, BorshDeserialize, Serialize)]
pub struct FeesSweptEvent {
    pub book: Pubkey,
    pub market: Pubkey,
    pub mint: Pubkey,
    pub amount: u64,
    pub treasury: Pubkey,
    pub destination: Pubkey,
}

/// Records quote-denominated protocol revenue leaving market custody.
#[derive(Debug, Clone, PartialEq, Eq, BorshDeserialize, Serialize)]
pub struct ProtocolFeesWithdrawnEvent {
    pub market: Pubkey,
    pub market_fees: Pubkey,
    pub super_admin: Pubkey,
    pub quote_mint: Pubkey,
    pub quote_vault: Pubkey,
    pub destination_quote_account: Pubkey,
    pub amount: u64,
    pub remaining_accrued_quote_fees: u64,
}

/// Records creation of a market-specific devnet test faucet.
#[derive(Debug, Clone, PartialEq, Eq, BorshDeserialize, Serialize)]
pub struct TestFaucetInitializedEvent {
    pub market: Pubkey,
    pub test_faucet: Pubkey,
    pub faucet_authority: Pubkey,
    pub base_mint: Pubkey,
    pub quote_mint: Pubkey,
    pub base_claim_amount: u64,
    pub quote_claim_amount: u64,
}

/// Records a claimant receiving both configured test assets.
#[derive(Debug, Clone, PartialEq, Eq, BorshDeserialize, Serialize)]
pub struct TestFaucetClaimedEvent {
    pub market: Pubkey,
    pub test_faucet: Pubkey,
    pub claimant: Pubkey,
    pub base_amount: u64,
    pub quote_amount: u64,
}

/// Records closure of a market-specific test faucet.
#[derive(Debug, Clone, PartialEq, Eq, BorshDeserialize, Serialize)]
pub struct TestFaucetClosedEvent {
    pub market: Pubkey,
    pub test_faucet: Pubkey,
    pub authority: Pubkey,
    pub base_mint: Pubkey,
    pub quote_mint: Pubkey,
}

/// Binary-compatible lifecycle tags shared by prediction events.
#[derive(Debug, Clone, Copy, PartialEq, Eq, BorshDeserialize, Serialize)]
pub enum PredictionStatus {
    Draft,
    Open,
    Frozen,
    Proposed,
    Resolved,
}
#[derive(Debug, Clone, Copy, PartialEq, Eq, BorshDeserialize, Serialize)]
pub enum OrderStatus {
    Open,
    Filled,
    Canceled,
}
#[derive(Debug, Clone, Copy, PartialEq, Eq, BorshDeserialize, Serialize)]
pub enum MultiOutcomeResolution {
    Winner(u8),
    Invalid,
}

/// Wire mirror of the on-chain MultiOutcomeMarketInitializedEvent.
#[derive(Debug, Clone, PartialEq, Eq, BorshDeserialize, Serialize)]
pub struct MultiOutcomeMarketInitializedEvent {
    pub market: Pubkey,
    pub authority: Pubkey,
    pub collateral_mint: Pubkey,
    pub collateral_vault: Pubkey,
    pub outcome_count: u8,
    pub payout_per_contract: u64,
    pub quantity_lot: u64,
}

/// Wire mirror of the on-chain MultiOutcomeMarketStatusEvent.
#[derive(Debug, Clone, PartialEq, Eq, BorshDeserialize, Serialize)]
pub struct MultiOutcomeMarketStatusEvent {
    pub market: Pubkey,
    pub authority: Pubkey,
    pub status: PredictionStatus,
}

/// Wire mirror of the on-chain MultiOutcomePositionInitializedEvent.
#[derive(Debug, Clone, PartialEq, Eq, BorshDeserialize, Serialize)]
pub struct MultiOutcomePositionInitializedEvent {
    pub market: Pubkey,
    pub owner: Pubkey,
    pub position: Pubkey,
}

/// Wire mirror of the on-chain MultiOutcomeCompleteSetEvent.
#[derive(Debug, Clone, PartialEq, Eq, BorshDeserialize, Serialize)]
pub struct MultiOutcomeCompleteSetEvent {
    pub market: Pubkey,
    pub owner: Pubkey,
    pub collateral_mint: Pubkey,
    pub split: bool,
    pub quantity: u64,
    pub collateral_atoms: u64,
    pub backing_reserve: u64,
}

/// Wire mirror of the on-chain MultiOutcomeOrderEvent.
#[derive(Debug, Clone, PartialEq, Eq, BorshDeserialize, Serialize)]
pub struct MultiOutcomeOrderEvent {
    pub market: Pubkey,
    pub owner: Pubkey,
    pub order: Pubkey,
    pub outcome: u8,
    pub side: OrderSide,
    pub price: u64,
    pub quantity: u64,
    pub status: OrderStatus,
}

/// Wire mirror of the on-chain MultiOutcomeFillEvent.
#[derive(Debug, Clone, PartialEq, Eq, BorshDeserialize, Serialize)]
pub struct MultiOutcomeFillEvent {
    pub market: Pubkey,
    pub maker: Pubkey,
    pub taker: Pubkey,
    pub order: Pubkey,
    pub outcome: u8,
    pub taker_side: OrderSide,
    pub price: u64,
    pub quantity: u64,
    pub collateral_atoms: u64,
    pub fee_atoms: u64,
}

/// Wire mirror of the on-chain MultiOutcomeFeeWithdrawnEvent.
#[derive(Debug, Clone, PartialEq, Eq, BorshDeserialize, Serialize)]
pub struct MultiOutcomeFeeWithdrawnEvent {
    pub market: Pubkey,
    pub authority: Pubkey,
    pub amount: u64,
}

/// Wire mirror of the on-chain MultiOutcomeResolutionEvent.
#[derive(Debug, Clone, PartialEq, Eq, BorshDeserialize, Serialize)]
pub struct MultiOutcomeResolutionEvent {
    pub market: Pubkey,
    pub outcome: Option<MultiOutcomeResolution>,
    pub status: PredictionStatus,
}

/// Wire mirror of the on-chain MultiOutcomeRedeemedEvent.
#[derive(Debug, Clone, PartialEq, Eq, BorshDeserialize, Serialize)]
pub struct MultiOutcomeRedeemedEvent {
    pub market: Pubkey,
    pub owner: Pubkey,
    pub outcome: MultiOutcomeResolution,
    pub quantities: [u64; 8],
    pub payout: u64,
    pub backing_reserve: u64,
}

/// Binary prediction result tags.
#[derive(Debug, Clone, Copy, PartialEq, Eq, BorshDeserialize, Serialize)]
pub enum PredictionResolution {
    Yes,
    No,
    Invalid,
}

/// GameDay live: an admin added (`active`) or removed a live operator key.
#[derive(Debug, Clone, PartialEq, Eq, BorshDeserialize, Serialize)]
pub struct LiveOperatorChangedEvent {
    pub operator: Pubkey,
    pub admin: Pubkey,
    pub active: bool,
}

/// GameDay live: a market's resolver made it a live market of one fixture.
#[derive(Debug, Clone, PartialEq, Eq, BorshDeserialize, Serialize)]
pub struct LivePredictionRegisteredEvent {
    pub market: Pubkey,
    pub fixture_id: u64,
    pub admin: Pubkey,
    pub dispute_window_seconds: u64,
}

/// GameDay live: a live market was paused (Frozen) or reopened (Open).
#[derive(Debug, Clone, PartialEq, Eq, BorshDeserialize, Serialize)]
pub struct LivePredictionStatusEvent {
    pub market: Pubkey,
    pub operator: Pubkey,
    pub status: PredictionStatus,
}

/// GameDay live: a paused market's resting order went back to its owner.
#[derive(Debug, Clone, PartialEq, Eq, BorshDeserialize, Serialize)]
pub struct LiveOrderCanceledEvent {
    pub market: Pubkey,
    pub order: Pubkey,
    pub owner: Pubkey,
    pub operator: Pubkey,
}

/// GameDay live: a live market's result was proposed or corrected.
#[derive(Debug, Clone, PartialEq, Eq, BorshDeserialize, Serialize)]
pub struct LivePredictionSettledEvent {
    pub market: Pubkey,
    pub operator: Pubkey,
    pub outcome: PredictionResolution,
    pub correction: bool,
}
