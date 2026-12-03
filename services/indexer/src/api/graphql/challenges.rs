//! Direct challenges a wallet made, was invited to or accepted, with every
//! create, accept and cancel instruction, so the app can show challenges
//! whose accounts are already closed.
use crate::api::ApiState;
use async_graphql::{Context, Json as GqlJson, Object, SimpleObject};
use serde_json::Value;
use solana_pubkey::Pubkey;
use sqlx::Row;
use std::str::FromStr;

#[derive(SimpleObject)]
pub struct ChallengeEvent {
    /// The challenge account address.
    pub challenge: String,
    /// `create_challenge`, `accept_challenge` or `cancel_challenge`.
    pub instruction: String,
    pub signature: String,
    pub slot: String,
    /// Unix seconds, when the block time is known.
    pub block_time: Option<String>,
    pub arguments: GqlJson<Value>,
    pub accounts: GqlJson<Value>,
}

/// Challenges a wallet appears in: as creator, as wallet invitee, or as the
/// one who accepted. Link-key invites name a one-time key, so they appear
/// for the invitee once accepted.
const CHALLENGE_EVENTS: &str = "
WITH mine AS (
    SELECT DISTINCT accounts->>'challenge' AS challenge
    FROM decoded_instructions
    WHERE instruction_name IN ('create_challenge','accept_challenge','cancel_challenge')
      AND (accounts->>'creator'=$1 OR accounts->>'acceptor'=$1 OR arguments->>'invitee'=$1)
    LIMIT 500
)
SELECT d.accounts->>'challenge' AS challenge, d.instruction_name, d.signature,
       t.slot, t.block_time, d.arguments, d.accounts
FROM decoded_instructions d
JOIN mine ON d.accounts->>'challenge'=mine.challenge
JOIN chain_transactions t USING(signature)
WHERE d.instruction_name IN ('create_challenge','accept_challenge','cancel_challenge')
ORDER BY t.slot, t.transaction_index, d.execution_index
LIMIT 1500";

#[derive(Default)]
pub struct ChallengesQuery;
#[Object]
impl ChallengesQuery {
    /// Every challenge event for `wallet`, oldest first.
    #[graphql(complexity = "200")]
    async fn wallet_challenges(
        &self,
        ctx: &Context<'_>,
        wallet: String,
    ) -> async_graphql::Result<Vec<ChallengeEvent>> {
        if wallet.len() > 44 || Pubkey::from_str(&wallet).is_err() {
            return Err("Invalid wallet".into());
        }
        let rows = sqlx::query(CHALLENGE_EVENTS)
            .bind(&wallet)
            .fetch_all(&ctx.data::<ApiState>()?.heavy)
            .await?;
        Ok(rows
            .into_iter()
            .map(|r| ChallengeEvent {
                challenge: r.get("challenge"),
                instruction: r.get("instruction_name"),
                signature: r.get("signature"),
                slot: r.get::<i64, _>("slot").to_string(),
                block_time: r.get::<Option<i64>, _>("block_time").map(|v| v.to_string()),
                arguments: GqlJson(r.get("arguments")),
                accounts: GqlJson(r.get("accounts")),
            })
            .collect())
    }
}
