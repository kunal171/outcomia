//! Club membership errors; append-only codes live in catalog.
pub use super::OutcomiaError::{
    AlreadyClubMember, ClubAdminExitMissing, ClubAdminLimitReached, ClubClosed,
    ClubCounterMismatch, ClubCreatorGrantRequired, ClubDepositAssetMismatch,
    ClubDepositBelowMinimum, ClubDepositMintLocked, ClubDepositOverflow, ClubDepositRulesNotSet,
    ClubDepositTooLow, ClubDisputeHold, ClubFeeShareTooHigh, ClubFeesNotWithdrawn,
    ClubHasLiveMarkets, ClubInviteExpired, ClubInviteNotExpired, ClubJoinRequestExpired,
    ClubJoinRequestNotExpired, ClubKindUnchanged, ClubMarketCountAlreadySet, ClubMarketCountNotSet,
    ClubMarketNotFinished, ClubMemberCapReached, ClubMembershipRequired, ClubMigrationNotNeeded,
    ClubNotOpen, ClubNotPublic, ClubOwnerLimitReached, ClubOwnerProtected, ClubPriceUpdateRequired,
    ClubRefundAccountsMissing, ClubTooLargeForPrivate, CollateralMintNotAllowed,
    InvalidClubDepositRules, InvalidClubListing, InvalidClubMarket, InvalidClubMember,
    InvalidClubName, InvalidClubRules, InvalidPriceUpdate, PriceConfidenceTooWide,
    PrivateClubCannotList, UnauthorizedClubAdmin, UnauthorizedClubOwner,
};
