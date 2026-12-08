//! Canonical Anchor error catalog.
//!
//! Anchor 1.2 permits only one `#[error_code]` definition per program IDL.
//! Domain modules re-export subsets of these variants for focused call sites,
//! while this catalog preserves the single public ABI.

use anchor_lang::prelude::*;

/// Stable program errors returned when an authorization, lifecycle, or order
/// invariant is violated.
#[error_code]
pub enum OutcomiaError {
    #[msg("Market is paused")]
    MarketPaused = 0,

    #[msg("Invalid market status")]
    InvalidMarketStatus = 1,

    #[msg("Market already initialized")]
    MarketAlreadyInitialized = 2,

    #[msg("Market not found")]
    MarketNotFound = 3,

    #[msg("Market is already paused")]
    MarketAlreadyPaused = 4,

    #[msg("Market is already active")]
    MarketAlreadyActive = 5,

    #[msg("Only the market authority can perform this action")]
    Unauthorized = 6,

    #[msg("Market must be paused before it can be closed")]
    MarketMustBePaused = 7,

    #[msg("Market is not active")]
    MarketNotActive = 8,

    #[msg("Invalid order ID")]
    InvalidOrderId = 9,

    #[msg("Price must be greater than zero")]
    InvalidPrice = 10,

    #[msg("Quantity must be greater than zero")]
    InvalidQuantity = 11,

    #[msg("Base and quote mints must be different")]
    IdenticalMints = 12,

    #[msg("Signer is not a protocol administrator")]
    UnauthorizedAdmin = 13,

    #[msg("Signer is not the program upgrade authority")]
    InvalidDeployer = 14,

    #[msg("Only the protocol super admin can perform this action")]
    UnauthorizedSuperAdmin = 15,

    #[msg("Invalid administrator address")]
    InvalidAdmin = 16,

    #[msg("Administrator is already disabled")]
    AdminAlreadyDisabled = 17,

    #[msg("Administrator is already active")]
    AdminAlreadyActive = 18,

    #[msg("The super administrator cannot be disabled or removed")]
    CannotModifySuperAdmin = 19,

    #[msg("Administrator must be disabled before removal")]
    AdminMustBeDisabled = 20,

    #[msg("Administrator is disabled")]
    AdminDisabled = 21,

    #[msg("Only the order owner can cancel this order")]
    UnauthorizedOrderOwner = 22,

    #[msg("Order does not belong to the supplied market")]
    OrderMarketMismatch = 23,

    #[msg("Only an open order can be canceled")]
    OrderNotOpen = 24,

    #[msg("Price tick size must be greater than zero")]
    InvalidPriceTickSize = 25,

    #[msg("Quantity lot size must be greater than zero")]
    InvalidQuantityLotSize = 26,

    #[msg("Price must be a multiple of the market tick size")]
    PriceNotOnTick = 27,

    #[msg("Quantity must be a multiple of the market lot size")]
    QuantityNotOnLot = 28,

    #[msg("Order notional arithmetic overflow")]
    OrderNotionalOverflow = 29,

    #[msg("Order notional is below one quote-mint unit")]
    OrderNotionalTooSmall = 30,

    #[msg("Collateral mint does not match the order side")]
    InvalidCollateralMint = 31,

    #[msg("Trader does not own the collateral token account")]
    InvalidCollateralOwner = 32,

    #[msg("Insufficient collateral balance")]
    InsufficientCollateral = 33,

    #[msg("Open-order counter overflow")]
    OpenOrderCountOverflow = 34,

    #[msg("Open-order counter underflow")]
    OpenOrderCountUnderflow = 35,

    #[msg("Market still contains open orders")]
    MarketHasOpenOrders = 36,

    #[msg("Market vaults must be empty before closing")]
    MarketVaultNotEmpty = 37,

    #[msg("Invalid market vault authority")]
    InvalidVaultAuthority = 38,

    #[msg("Price level belongs to a different market")]
    PriceLevelMarketMismatch = 39,

    #[msg("Price-level side does not match the order side")]
    PriceLevelSideMismatch = 40,

    #[msg("Price-level price does not match the order price")]
    PriceLevelPriceMismatch = 41,

    #[msg("Supplied order is not the current price-level tail")]
    InvalidPriceLevelTail = 42,

    #[msg("Order does not belong to the supplied price level")]
    OrderPriceLevelMismatch = 43,

    #[msg("Price-level order count overflow")]
    PriceLevelOrderCountOverflow = 44,

    #[msg("Price-level quantity overflow")]
    PriceLevelQuantityOverflow = 45,

    #[msg("Order ID counter overflow")]
    OrderIdOverflow = 46,

    #[msg("Invalid combination of better and worse price-level neighbors")]
    InvalidPriceLevelNeighbors = 47,

    #[msg("Supplied level is not the market's current best level")]
    BestPriceLevelMismatch = 48,

    #[msg("New price does not have better priority than the current best price")]
    InvalidPriceLevelOrdering = 49,

    #[msg("Supplied price-level account is not canonical")]
    NoncanonicalPriceLevel = 50,

    #[msg("Supplied FIFO order neighbor does not match the order link")]
    InvalidOrderNeighbor = 51,

    #[msg("Supplied FIFO neighbor does not link back to the canceled order")]
    BrokenOrderQueueLink = 52,

    #[msg("Price-level order count underflow")]
    PriceLevelOrderCountUnderflow = 53,

    #[msg("Price-level remaining quantity underflow")]
    PriceLevelQuantityUnderflow = 54,

    #[msg("Supplied order account is not canonical")]
    NoncanonicalOrder = 55,

    #[msg("Price-level rent recipient does not match the stored rent payer")]
    InvalidPriceLevelRentRecipient = 56,

    #[msg("Final order does not match the price-level queue endpoints")]
    InvalidPriceLevelEndpoints = 57,

    #[msg("Empty price level has a nonzero remaining quantity")]
    InvalidPriceLevelAggregate = 58,

    #[msg("Deposit amount must be greater than zero")]
    InvalidDepositAmount = 59,

    #[msg("Deposit mint is neither the market base nor quote mint")]
    InvalidDepositMint = 60,

    #[msg("Trader balance belongs to a different market")]
    TraderBalanceMarketMismatch = 61,

    #[msg("Trader balance belongs to a different owner")]
    TraderBalanceOwnerMismatch = 62,

    #[msg("Free balance overflow")]
    FreeBalanceOverflow = 63,

    #[msg("Locked balance overflow")]
    LockedBalanceOverflow = 64,

    #[msg("Locked balance underflow")]
    LockedBalanceUnderflow = 65,

    #[msg("Insufficient token balance for deposit")]
    InsufficientDepositFunds = 66,

    #[msg("Withdrawal amount must be greater than zero")]
    InvalidWithdrawalAmount = 67,

    #[msg("Withdrawal mint is neither the market base nor quote mint")]
    InvalidWithdrawalMint = 68,

    #[msg("Insufficient free balance")]
    InsufficientFreeBalance = 69,

    #[msg("Withdrawal destination is not owned by the trader")]
    InvalidWithdrawalDestinationOwner = 70,

    #[msg("Market vault contains insufficient tokens")]
    InsufficientVaultFunds = 71,

    #[msg("Maker and taker orders must be on opposite sides")]
    MatchingSameSide = 72,

    #[msg("Taker limit price does not cross the maker price")]
    OrdersDoNotCross = 73,

    #[msg("Maker order has insufficient locked collateral")]
    InvalidMakerCollateral = 74,

    #[msg("A trader cannot match against their own order")]
    SelfTradeNotAllowed = 75,

    #[msg("Matching must use the best opposing price level")]
    MakerNotAtBestPrice = 76,

    #[msg("Matching must consume the FIFO head order")]
    MakerNotFifoHead = 77,

    #[msg("Taker fee rate exceeds the protocol maximum")]
    FeeRateTooHigh = 78,

    #[msg("Fee calculation overflow")]
    FeeCalculationOverflow = 79,

    #[msg("Market fee account belongs to a different market")]
    MarketFeesMarketMismatch = 80,

    #[msg("Market fee account uses a different quote mint")]
    MarketFeesQuoteMintMismatch = 81,

    #[msg("Accrued protocol fees must be withdrawn before closing the market")]
    MarketFeesNotEmpty = 82,

    #[msg("Market fee accumulator overflow")]
    FeeAccrualOverflow = 83,

    #[msg("Protocol fee withdrawal amount must be greater than zero")]
    InvalidFeeWithdrawalAmount = 84,

    #[msg("Protocol fee withdrawal exceeds accrued fees")]
    InsufficientAccruedFees = 85,

    #[msg("Protocol fee destination must use the market quote mint")]
    InvalidFeeDestinationMint = 86,

    #[msg("Faucet claim amounts must be greater than zero")]
    InvalidFaucetClaimAmount = 87,

    #[msg("Only valueless mints with zero supply may initialize a test faucet")]
    FaucetMintSupplyNotZero = 88,

    #[msg("The super administrator must control both test mint authorities")]
    InvalidFaucetMintAuthority = 89,

    #[msg("Faucet configuration does not belong to the supplied market")]
    FaucetMarketMismatch = 90,

    #[msg("Faucet mint does not match the configured market asset")]
    FaucetMintMismatch = 91,

    #[msg("Faucet destination token account is not owned by the claimant")]
    InvalidFaucetDestinationOwner = 92,

    #[msg("The market test faucet must be closed before closing the market")]
    FaucetMustBeClosed = 93,

    #[msg("Market symbols must be 1-16 ASCII letters, digits, '.', '-' or '_'")]
    InvalidMarketSymbol = 94,

    #[msg("Market display name must be 1-64 printable ASCII characters without outer whitespace")]
    InvalidMarketDisplayName = 95,

    #[msg("Prediction market metadata is unavailable until prediction settlement is implemented")]
    PredictionMarketUnavailable = 96,

    #[msg("Market metadata belongs to a different market")]
    MarketMetadataMismatch = 97,

    #[msg("Prediction trading close time must be in the future")]
    InvalidPredictionCloseTime = 98,

    #[msg("Prediction resolution cannot begin before trading closes")]
    InvalidPredictionResolutionTime = 99,

    #[msg("Prediction fallback activation and deadline must follow the resolution window")]
    InvalidPredictionFallback = 100,

    #[msg("Prediction resolver keys must be nonzero and primary and fallback must differ")]
    InvalidPredictionResolver = 101,

    #[msg("Prediction resolution delay must be positive and fit signed timestamp arithmetic")]
    InvalidPredictionResolutionDelay = 102,

    #[msg("Prediction payout must be positive and even for exact Invalid settlement")]
    InvalidPredictionPayout = 103,

    #[msg("Prediction price tick must be positive, below payout and divide it exactly")]
    InvalidPredictionPriceTick = 104,

    #[msg("Prediction rules URI must be bounded printable ASCII using ar:// or https://")]
    InvalidPredictionRulesUri = 105,

    #[msg("Prediction question and rules hashes must be nonzero")]
    InvalidPredictionRulesHash = 106,

    #[msg("Prediction timestamp plus resolution delay exceeds the timestamp range")]
    PredictionTimestampOverflow = 107,

    #[msg("Prediction position belongs to a different market")]
    PredictionPositionMarketMismatch = 108,

    #[msg("Prediction position belongs to a different wallet")]
    PredictionPositionOwnerMismatch = 109,

    #[msg("Token mint does not match the prediction market collateral")]
    InvalidPredictionCollateralMint = 110,

    #[msg("Token vault does not match the prediction market custody account")]
    InvalidPredictionVault = 111,

    #[msg("A resolved prediction market cannot accept new collateral deposits")]
    PredictionDepositAfterResolution = 112,

    #[msg("Prediction collateral source is not owned by the signing wallet")]
    InvalidPredictionTokenOwner = 113,

    #[msg("Contract quantity must be a positive whole number")]
    InvalidPredictionContractQuantity = 114,

    #[msg("Complete sets may only be split while the market is open and before close")]
    PredictionSplitUnavailable = 115,

    #[msg("Complete sets may only be merged in Open, Frozen or Proposed markets")]
    PredictionMergeUnavailable = 116,

    #[msg("Not enough free YES and NO positions to merge")]
    InsufficientPredictionPositions = 117,

    #[msg("Prediction quantity, payout or reserve exceeds u64")]
    PredictionAccountingOverflow = 118,

    #[msg("Prediction supply or backing reserve cannot cover the complete set")]
    PredictionBackingUnderflow = 119,

    #[msg("Only the prediction market authority may open this market")]
    UnauthorizedPredictionAuthority = 120,

    #[msg("Only a draft prediction market can be opened")]
    PredictionNotDraft = 121,

    #[msg("A prediction market cannot be opened at or after its close time")]
    PredictionOpeningClosed = 122,

    #[msg("The market creator must be its primary outcome resolver")]
    PredictionCreatorMustResolve = 123,

    #[msg("Prediction book belongs to a different market")]
    PredictionBookMarketMismatch = 124,
    #[msg("Prediction orders require an open market before its close time")]
    PredictionOrderUnavailable = 125,
    #[msg("This placement path requires an empty outcome/side price list")]
    PredictionSideNotEmpty = 126,
    #[msg("Prediction price must be positive, below payout and tick-aligned")]
    InvalidPredictionOrderPrice = 127,
    #[msg("A crossing prediction order must use the matching path")]
    PredictionOrderWouldCross = 128,
    #[msg("Prediction order ID must match the book's next positive ID")]
    InvalidPredictionOrderId = 129,
    #[msg("Prediction level identity or book linkage is invalid")]
    InvalidPredictionPriceLevel = 130,
    #[msg("Prediction queue tail identity, status or links are invalid")]
    InvalidPredictionTail = 131,
    #[msg("Prediction order must be open")]
    PredictionOrderNotOpen = 132,
    #[msg("Only the prediction order owner may cancel it")]
    UnauthorizedPredictionOrderOwner = 133,
    #[msg("Prediction FIFO neighbors are missing, stale or invalid")]
    InvalidPredictionOrderNeighbor = 134,
    #[msg("Empty prediction level rent must return to its original payer")]
    InvalidPredictionRentRecipient = 135,
    #[msg("Prediction order backing or book counters are inconsistent")]
    PredictionOrderAccountingMismatch = 136,
    #[msg("Prediction maker and taker must be on opposite sides")]
    PredictionMatchingSameSide = 137,
    #[msg("Prediction limit price does not cross the resting maker")]
    PredictionOrdersDoNotCross = 138,
    #[msg("Prediction traders cannot match their own resting orders")]
    PredictionSelfTrade = 139,
    #[msg("Prediction matching must use the best opposing price")]
    PredictionMakerNotBest = 140,
    #[msg("Prediction matching must use the oldest open order at that price")]
    PredictionMakerNotHead = 141,

    #[msg("Shared balance owner, mint or address is invalid")]
    InvalidAssetBalance = 142,
    #[msg("Shared book kind or underlying market is invalid")]
    SharedMarketKindMismatch = 143,
    #[msg("Shared order book or queue accounts are inconsistent")]
    InvalidSharedBook = 144,
    #[msg("A shared price/FIFO neighbor is missing, stale or invalid")]
    InvalidSharedNeighbor = 145,
    #[msg("Only the shared order owner may cancel it")]
    UnauthorizedSharedOrderOwner = 146,
    #[msg("Shared book still has open orders or unwithdrawn fees")]
    SharedBookNotEmpty = 147,
    #[msg("Close the shared book before closing its underlying market")]
    SharedBookMustBeClosed = 148,
    #[msg("Prediction outcome is not ready for proposal or finalization")]
    PredictionResolutionUnavailable = 149,
    #[msg("Only the active configured resolver may propose or correct")]
    UnauthorizedPredictionResolver = 150,
    #[msg("Prediction evidence URI and hash must be nonempty and bounded")]
    InvalidPredictionEvidence = 151,
    #[msg("A proposal already exists or the correction window has ended")]
    PredictionProposalUnavailable = 152,
    #[msg("Fallback activation or timeout conditions are not met")]
    PredictionFallbackUnavailable = 153,
    #[msg("Prediction market has not reached a final outcome")]
    PredictionNotResolved = 154,
    #[msg("There are no selected free contracts to redeem")]
    NothingToRedeem = 155,

    #[msg("Multi-outcome markets require two to eight outcomes")]
    InvalidMultiOutcomeCount = 156,
    #[msg("Outcome ID is outside this market's immutable outcome list")]
    InvalidMultiOutcomeId = 157,
    #[msg("Outcome labels must be distinct, trimmed, nonempty and bounded UTF-8")]
    InvalidMultiOutcomeLabel = 158,
    #[msg("Multi-outcome face payout must be positive")]
    InvalidMultiOutcomePayout = 159,
    #[msg("Multi-outcome price must be positive, below payout and tick aligned")]
    InvalidMultiOutcomePrice = 160,
    #[msg("Multi-outcome lot or quantity cannot support exact settlement")]
    InvalidMultiOutcomeLot = 161,
    #[msg("Multi-outcome accounting exceeds the supported collateral amount")]
    MultiOutcomeAccountingOverflow = 162,
    #[msg("Multi-outcome supplies are inconsistent with the lifecycle")]
    MultiOutcomeSupplyMismatch = 163,
    #[msg("Unused outcome slots must remain zero")]
    MultiOutcomeInactiveSlot = 164,
    #[msg("Multi-outcome position owner, market or quantities are inconsistent")]
    InvalidMultiOutcomePosition = 165,
    #[msg("Multi-outcome reserve accounting or physical backing is inconsistent")]
    MultiOutcomeReserveMismatch = 166,
    #[msg("Multi-outcome book has reached its resting order capacity")]
    MultiOutcomeBookFull = 167,
    #[msg("Multi-outcome book index, order or counters are inconsistent")]
    InvalidMultiOutcomeBook = 168,
    #[msg("The taker fee changed; refresh the quote before signing")]
    MultiOutcomeFeeQuoteChanged = 169,
    #[msg("Staged multi-outcome terms, offset, owner or content hash are invalid")]
    InvalidMultiOutcomeTerms = 170,
    #[msg("Price tick times quantity lot must be at least one whole base token")]
    SpotIncrementsTooFine = 171,
    #[msg("The correction window for this resolver phase has closed")]
    PredictionCorrectionWindowClosed = 172,
    #[msg("A complementary match needs the other outcome on the same side of a binary book")]
    InvalidComplementMatch = 173,

    #[msg("Club names must be trimmed, nonempty and at most 64 bytes of UTF-8")]
    InvalidClubName = 174,
    #[msg("Only a current club admin can do this")]
    UnauthorizedClubAdmin = 175,
    #[msg("Only the club owner can do this")]
    UnauthorizedClubOwner = 176,
    #[msg("The wallet is already a member of this club")]
    AlreadyClubMember = 177,
    #[msg("The club invitation has expired")]
    ClubInviteExpired = 178,
    #[msg("The club invitation has not expired yet")]
    ClubInviteNotExpired = 179,
    #[msg("The club owner must transfer ownership before leaving or losing the admin role")]
    ClubOwnerProtected = 180,
    #[msg("Club member, invitation or nominee does not belong to this club and wallet")]
    InvalidClubMember = 181,
    #[msg("Club member counters are inconsistent")]
    ClubCounterMismatch = 182,
    #[msg("The club fee share cannot exceed 5,000 basis points (half of the taker fee)")]
    ClubFeeShareTooHigh = 183,
    #[msg("Club market terms or club binding are invalid")]
    InvalidClubMarket = 184,
    #[msg("Only current club members can do this in a members-only market")]
    ClubMembershipRequired = 185,

    #[msg("Club topics are trimmed, nonempty and at most 32 bytes; descriptions at most 280; notes at most 140")]
    InvalidClubListing = 186,
    #[msg("This club is not listed as public and verified by a protocol admin")]
    ClubNotPublic = 187,
    #[msg("This club is not listed as open and verified by a protocol admin")]
    ClubNotOpen = 188,
    #[msg("The club join request has expired")]
    ClubJoinRequestExpired = 189,
    #[msg("The club join request has not expired yet")]
    ClubJoinRequestNotExpired = 190,

    #[msg("This club has reached its member limit")]
    ClubMemberCapReached = 191,
    #[msg("This wallet already owns the maximum number of clubs")]
    ClubOwnerLimitReached = 192,
    #[msg("This club already has the maximum number of admins")]
    ClubAdminLimitReached = 193,
    #[msg("Only public clubs can be listed")]
    PrivateClubCannotList = 194,
    #[msg("Club rules must allow at least one member, one owned club and one admin")]
    InvalidClubRules = 195,
    #[msg("This club account does not need migration or is not a club")]
    ClubMigrationNotNeeded = 196,

    #[msg("Club deposit rules are not set yet")]
    ClubDepositRulesNotSet = 197,
    #[msg("Deposit minimums must be positive, the SOL buffer 100-300%, price age 1-300 seconds and confidence at most 10%")]
    InvalidClubDepositRules = 198,
    #[msg("This club's deposit is held in a different token")]
    ClubDepositAssetMismatch = 199,
    #[msg("The deposit must bring the club to at least its minimum (SOL: with the price buffer)")]
    ClubDepositTooLow = 200,
    #[msg("This club's deposit is below the minimum; top it up to create or open markets")]
    ClubDepositBelowMinimum = 201,
    #[msg("A fresh SOL/USD price update is required for a club with a SOL deposit")]
    ClubPriceUpdateRequired = 202,
    #[msg("The SOL/USD price is for another feed, too old, not fully verified or not positive")]
    InvalidPriceUpdate = 203,
    #[msg("The SOL/USD price confidence band is too wide")]
    PriceConfidenceTooWide = 204,
    #[msg("This club's market count is already set")]
    ClubMarketCountAlreadySet = 205,
    #[msg("Deposit arithmetic overflowed")]
    ClubDepositOverflow = 206,
    #[msg("This club's market count must be recorded by the platform before it creates markets")]
    ClubMarketCountNotSet = 207,

    #[msg("This club is closed")]
    ClubClosed = 208,
    #[msg("Every club market must be settled before the club closes")]
    ClubHasLiveMarkets = 209,
    #[msg("Only a resolved club market, or an unopened draft past its close time, can be settled")]
    ClubMarketNotFinished = 210,
    #[msg("Withdraw this market's club fees before settling it")]
    ClubFeesNotWithdrawn = 211,
    #[msg("The club has more members than a private club allows")]
    ClubTooLargeForPrivate = 212,
    #[msg("The club is already of this type")]
    ClubKindUnchanged = 213,
    #[msg(
        "The deposit vault, owner token account and token program are required for a USDC deposit"
    )]
    ClubRefundAccountsMissing = 214,

    #[msg("Dispute settings must have windows and a ruling deadline of 1 second to 30 days, a bond of at least 1 token and a treasury")]
    InvalidDisputeConfig = 215,
    #[msg("This market cannot be disputed now: it needs a pending proposal inside its dispute window and no earlier dispute")]
    DisputeUnavailable = 216,
    #[msg("Only wallets holding contracts in this market can dispute it")]
    DisputerHoldsNothing = 217,
    #[msg("A dispute is open on this market; wait for the ruling")]
    DisputeOpen = 218,
    #[msg("There is no open dispute on this market")]
    NoOpenDispute = 219,
    #[msg("This admin cannot rule: the market's creator, resolvers and club admins are excluded")]
    IneligibleDisputeRuler = 220,
    #[msg(
        "An overturn must choose a different, valid outcome; use the invalid ruling for invalid"
    )]
    InvalidDisputeRuling = 221,
    #[msg("The ruling deadline has not passed yet")]
    DisputeRulingNotExpired = 222,
    #[msg("The ruling deadline has passed; the market can only become invalid")]
    DisputeRulingExpired = 223,
    #[msg("The dispute window has not ended yet")]
    DisputeWindowOpen = 224,
    #[msg("The bond account does not belong to the treasury or the disputer")]
    InvalidBondRecipient = 225,

    #[msg("This wallet is not approved to open clubs; apply through a club creation track")]
    ClubCreatorGrantRequired = 226,

    #[msg("A wallet that stops being a club admin needs its exit record account")]
    ClubAdminExitMissing = 227,

    #[msg("This club has an open dispute or a penalty that is not collected yet")]
    ClubDisputeHold = 228,

    #[msg("A market needs a review delay of at most 7 days and a fallback resolver with a start and a deadline within 30 days each")]
    PredictionScheduleUnbounded = 229,

    #[msg("A market can be voided only 60 days after its resolution time, if nobody proposed an outcome")]
    PredictionMarketNotStranded = 230,

    #[msg("Challenges need an open market before its close time")]
    ChallengeUnavailable = 231,
    #[msg("A challenge needs a price between zero and the payout on the market's tick, a positive quantity and another wallet's key")]
    InvalidChallengeTerms = 232,
    #[msg("Only the invited key can accept this challenge")]
    ChallengeInviteMismatch = 233,
    #[msg("A challenge cannot be accepted by its creator")]
    ChallengeSelfAccept = 234,
    #[msg("Only the creator can cancel a challenge while its market is still trading")]
    ChallengeStillOpen = 235,
    #[msg("The taker fee changed after your quote; check the new fee and try again")]
    FeeQuoteChanged = 236,
    #[msg("Only a filled or cancelled order can be closed")]
    OrderStillOpen = 237,
    #[msg("This token isn't on the protocol's list of club market collateral")]
    CollateralMintNotAllowed = 238,
    #[msg("The club deposit token can't change once set: clubs hold deposits in it")]
    ClubDepositMintLocked = 239,
    #[msg("Only the proposed wallet can accept the super admin role")]
    NotProposedSuperAdmin = 240,
    #[msg("A market's own dispute window must be 15 minutes to the regular window, set before any proposal")]
    InvalidMarketDisputeWindow = 241,
    #[msg("Only an active admin or a live operator can run live markets")]
    LiveOperatorRequired = 242,
    #[msg("A live market must be an unresolved public binary market of the signing resolver, with a review delay and dispute window of at most 15 minutes")]
    LiveMarketUnavailable = 243,
    #[msg("Pause the live market before cancelling its orders")]
    LiveTradingOpen = 244,
    #[msg("A paused live market reopens only before its close time, with no proposal and an empty order book")]
    LiveResumeUnavailable = 245,
    #[msg("GameDay requires the configured six-decimal USDC deposit mint")]
    InvalidGameDayMint = 246,
    #[msg("GameDay entries close at kickoff")]
    GameDayEntryClosed = 247,
    #[msg("GameDay requires nonzero fixture, roster, rules and lineup commitments")]
    InvalidGameDayCommitment = 248,
    #[msg("This GameDay entry cannot be refunded yet")]
    GameDayRefundRequiresOwner = 249,
    #[msg("These entries cannot be paired or refunded")]
    GameDayPairUnavailable = 250,
}
