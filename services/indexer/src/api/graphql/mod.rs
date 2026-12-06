//! GraphQL domain objects; HTTP/session handling lives in the parent module.
mod accounts;
mod challenges;
mod charts;
mod club_applications;
mod documents;
mod leaderboards;
mod markets;
mod profiles;
mod receipts;
mod stats;
mod subscriptions;
mod wallet;
use async_graphql::MergedObject;
pub use subscriptions::Changes;
#[derive(MergedObject, Default)]
pub struct Query(
    accounts::AccountsQuery,
    markets::MarketsQuery,
    wallet::WalletQuery,
    charts::ChartsQuery,
    receipts::ReceiptsQuery,
    profiles::ProfilesQuery,
    leaderboards::LeaderboardsQuery,
    club_applications::ClubApplicationsQuery,
    challenges::ChallengesQuery,
    documents::DocumentsQuery,
    stats::StatsQuery,
);
#[derive(MergedObject, Default)]
pub struct Mutation(
    profiles::ProfilesMutation,
    club_applications::ClubApplicationsMutation,
);
