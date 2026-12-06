//! Shared PDA namespaces and numeric boundaries used by the program and tests.

use anchor_lang::prelude::*;

/// Namespace for markets keyed by their ordered base/quote mint pair.
#[constant]
pub const MARKET_SEED: &[u8] = b"market";

/// Prediction market keyed by a program-wide 32-byte identifier.
#[constant]
pub const PREDICTION_MARKET_SEED: &[u8] = b"prediction_market";

/// Internal prediction ledger: [namespace, prediction market, owner].
#[constant]
pub const PREDICTION_POSITION_SEED: &[u8] = b"prediction_position";

/// Index root: [namespace, prediction market].
#[constant]
pub const PREDICTION_BOOK_SEED: &[u8] = b"prediction_book";

/// FIFO price level: [namespace, market, outcome, side, price_le].
#[constant]
pub const PREDICTION_PRICE_LEVEL_SEED: &[u8] = b"prediction_level";

/// Market-wide submission identity: [namespace, market, order_id_le].
#[constant]
pub const PREDICTION_ORDER_SEED: &[u8] = b"prediction_order";

/// Namespace for the human-readable metadata attached to one market.
///
/// PDA: ["market_metadata", market]
#[constant]
pub const MARKET_METADATA_SEED: &[u8] = b"market_metadata";

/// Maximum UTF-8 byte length accepted for base and quote symbols.
pub const MARKET_SYMBOL_MAX_LENGTH: usize = 16;

/// Maximum UTF-8 byte length accepted for a market display name.
pub const MARKET_DISPLAY_NAME_MAX_LENGTH: usize = 64;

/// Namespace for market-local orders keyed by their monotonic order ID.
#[constant]
pub const ORDER_SEED: &[u8] = b"order";

/// Inclusive raw-price boundary exposed to clients and future validation.
#[constant]
pub const MIN_PRICE: u64 = 1;

/// Largest representable raw integer price.
#[constant]
pub const MAX_PRICE: u64 = u64::MAX;

/// Largest representable raw base-asset quantity.
#[constant]
pub const MAX_QUANTITY: u64 = u64::MAX;

/// Singleton protocol-governance configuration.
#[constant]
pub const PROTOCOL_CONFIG_SEED: &[u8] = b"protocol_config";

/// Per-wallet administrator record namespace.
#[constant]
pub const ADMIN_SEED: &[u8] = b"admin";

/// Stateless PDA that owns both token vaults belonging to a market.
#[constant]
pub const VAULT_AUTHORITY_SEED: &[u8] = b"vault-authority";

/// Token vault namespace; the remaining seeds are the market and asset mint.
#[constant]
pub const VAULT_SEED: &[u8] = b"vault";

/// Namespace for one active market-side-price queue.
#[constant]
pub const PRICE_LEVEL_SEED: &[u8] = b"price_level";

/// Seed for the canonical balance account belonging to one trader in one market.
///
/// PDA:
/// ["trader_balance", market, trader]
#[constant]
pub const TRADER_BALANCE_SEED: &[u8] = b"trader_balance";

/// Namespace for one market's quote-denominated protocol-fee accumulator.
///
/// PDA:
/// ["market_fees", market]
#[constant]
pub const MARKET_FEES_SEED: &[u8] = b"market_fees";

/// Namespace for one market's explicitly configured test-token faucet.
#[constant]
pub const TEST_FAUCET_SEED: &[u8] = b"test_faucet";

/// Stateless PDA that owns the mint authority of faucet-enabled test mints.
#[constant]
pub const TEST_FAUCET_AUTHORITY_SEED: &[u8] = b"test_faucet_authority";

/// Global fungible ledger: [asset_balance, owner, mint].
#[constant]
pub const ASSET_BALANCE_SEED: &[u8] = b"asset_balance";
/// Shared custody: [asset_vault, mint].
#[constant]
pub const ASSET_VAULT_SEED: &[u8] = b"asset_vault";
/// Stateless signing authority: [asset_authority, mint].
#[constant]
pub const ASSET_AUTHORITY_SEED: &[u8] = b"asset_authority";
/// Independent execution root; legacy market queues remain recoverable.
#[constant]
pub const SHARED_BOOK_SEED: &[u8] = b"shared_book";
#[constant]
pub const SHARED_ORDER_SEED: &[u8] = b"shared_order";
#[constant]
pub const SHARED_LEVEL_SEED: &[u8] = b"shared_level";

/// Single-winner multi-outcome namespace, separate from deployed binary markets.
#[constant]
pub const MULTI_OUTCOME_MARKET_SEED: &[u8] = b"multi_market";
/// Outcome quantities only; shared per-asset balances remain independently reusable.
#[constant]
pub const MULTI_OUTCOME_POSITION_SEED: &[u8] = b"multi_position";

#[constant]
pub const MULTI_OUTCOME_BOOK_SEED: &[u8] = b"multi_book";
#[constant]
pub const MULTI_OUTCOME_ORDER_SEED: &[u8] = b"multi_order";

/// Club keyed by a creator-chosen identifier: ["club", club_id].
#[constant]
pub const CLUB_SEED: &[u8] = b"club";

/// Active membership: ["club_member", club, wallet].
#[constant]
pub const CLUB_MEMBER_SEED: &[u8] = b"club_member";

/// When a wallet last stopped being a club admin: ["club_admin_exit", club, wallet].
#[constant]
pub const CLUB_ADMIN_EXIT_SEED: &[u8] = b"club_admin_exit";
/// How long a former club admin may not rule on disputes over its markets.
pub const CLUB_ADMIN_EXIT_SECONDS: i64 = 90 * 24 * 60 * 60;

/// Pending invitation: ["club_invite", club, wallet].
#[constant]
pub const CLUB_INVITE_SEED: &[u8] = b"club_invite";

/// Platform club rules set by the super-admin: ["club_rules_config"].
#[constant]
pub const CLUB_RULES_CONFIG_SEED: &[u8] = b"club_rules_config";

/// Clubs a wallet currently owns: ["club_owner", wallet].
#[constant]
pub const CLUB_OWNER_SEED: &[u8] = b"club_owner";

/// Permission to create clubs: ["club_creator", wallet].
#[constant]
pub const CLUB_CREATOR_SEED: &[u8] = b"club_creator";

/// Maximum UTF-8 byte length of a club name.
pub const CLUB_NAME_MAX_LENGTH: usize = 64;

/// Invitations can be accepted for seven days after they are issued.
#[constant]
pub const CLUB_INVITE_TTL_SECONDS: i64 = 7 * 24 * 60 * 60;

/// Public listing of a club: ["club_listing", club].
#[constant]
pub const CLUB_LISTING_SEED: &[u8] = b"club_listing";

/// Pending request to join a public club: ["club_join_request", club, wallet].
#[constant]
pub const CLUB_JOIN_REQUEST_SEED: &[u8] = b"club_join_request";

/// Join requests can be approved for seven days after they are made.
#[constant]
pub const CLUB_JOIN_REQUEST_TTL_SECONDS: i64 = 7 * 24 * 60 * 60;

/// Maximum UTF-8 byte lengths of listing and request text.
pub const CLUB_TOPIC_MAX_LENGTH: usize = 32;
pub const CLUB_DESCRIPTION_MAX_LENGTH: usize = 280;
pub const CLUB_REQUEST_NOTE_MAX_LENGTH: usize = 140;

/// Singleton club fee-share configuration: ["club_fee_config"].
#[constant]
pub const CLUB_FEE_CONFIG_SEED: &[u8] = b"club_fee_config";

/// Binary market in the club namespace: ["club_prediction_market", market_id].
#[constant]
pub const CLUB_PREDICTION_MARKET_SEED: &[u8] = b"club_prediction_market";
/// Multi-outcome markets in the club namespace (#68). Public multi-outcome
/// instructions only derive `MULTI_OUTCOME_MARKET_SEED`, so they never reach these.
pub const CLUB_MULTI_OUTCOME_MARKET_SEED: &[u8] = b"club_multi_market";

/// Club binding of a club market: ["club_market", market].
#[constant]
pub const CLUB_MARKET_SEED: &[u8] = b"club_market";

/// Book of a club market: ["club_book", market]. Its orders and levels use the
/// shared order/level seeds under this book's address.
#[constant]
pub const CLUB_BOOK_SEED: &[u8] = b"club_book";

/// Token vault of a club's USDC security deposit: ["club_deposit_vault", club].
/// Its token authority is the club account.
#[constant]
pub const CLUB_DEPOSIT_VAULT_SEED: &[u8] = b"club_deposit_vault";

/// Decimals of USD amounts in deposit rules ($1 = 1_000_000).
pub const USD_DECIMALS: u32 = 6;

/// Bounds the super-admin may set for deposit rules.
pub const MIN_SOL_BUFFER_BPS: u16 = 10_000;
pub const MAX_SOL_BUFFER_BPS: u16 = 30_000;
pub const MAX_PRICE_AGE_LIMIT_SECONDS: u32 = 300;
pub const MAX_PRICE_CONF_LIMIT_BPS: u16 = 1_000;

/// Settlement marker of a club market: ["club_market_settled", club_market].
#[constant]
pub const CLUB_MARKET_SETTLED_SEED: &[u8] = b"club_market_settled";

/// Platform dispute settings: ["dispute_config"].
#[constant]
pub const DISPUTE_CONFIG_SEED: &[u8] = b"dispute_config";

/// Longest review delay of a new prediction market (7 days).
pub const MAX_RESOLUTION_DELAY_SECONDS: u64 = 7 * 24 * 60 * 60;
/// Longest a new market's fallback may wait for, and then keep, its window (30
/// days each), so that a market nobody resolves ends within 60 days.
pub const MAX_FALLBACK_PERIOD_SECONDS: i64 = 30 * 24 * 60 * 60;
/// How long after its resolution time a market nobody proposed an outcome for
/// may be voided by an admin (60 days).
pub const STRANDED_MARKET_SECONDS: i64 = 60 * 24 * 60 * 60;

/// Per-market dispute record: ["market_dispute", market].
#[constant]
pub const MARKET_DISPUTE_SEED: &[u8] = b"market_dispute";

/// Token account holding a dispute bond: ["dispute_bond", market].
#[constant]
pub const DISPUTE_BOND_SEED: &[u8] = b"dispute_bond";

/// Longest dispute window or ruling deadline the super-admin may set (30 days).
pub const MAX_DISPUTE_PERIOD_SECONDS: u64 = 30 * 24 * 60 * 60;
/// Shortest dispute window a single market may be given (15 minutes).
pub const MIN_MARKET_DISPUTE_WINDOW_SECONDS: u64 = 15 * 60;

/// Seed for a direct challenge: one creator's stake, acceptable by one key.
pub const CHALLENGE_SEED: &[u8] = b"challenge";

/// Bot key allowed to run GameDay live markets: ["live_operator", operator].
#[constant]
pub const LIVE_OPERATOR_SEED: &[u8] = b"live_operator";

/// Marks a public binary market as a GameDay live market: ["live_market", market].
#[constant]
pub const LIVE_MARKET_SEED: &[u8] = b"live_market";

/// Longest review delay and dispute window of a live market (15 minutes), so
/// a result proposed during a match pays out 15 minutes later.
pub const LIVE_PAYOUT_SECONDS: u64 = 15 * 60;
