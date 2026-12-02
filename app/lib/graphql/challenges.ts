/** Challenge history from the indexer: every create, accept and cancel for
 * challenges a wallet made, was invited to or accepted. */
import { graphql } from "./client";

export interface ChallengeEvent {
  challenge: string;
  instruction: "create_challenge" | "accept_challenge" | "cancel_challenge";
  signature: string;
  slot: string;
  blockTime: string | null;
  arguments: Record<string, unknown>;
  accounts: Record<string, string>;
}

export async function getWalletChallenges(wallet: string) {
  const data = await graphql<{ walletChallenges: ChallengeEvent[] }>(
    `
      query WalletChallenges($wallet: String!) {
        walletChallenges(wallet: $wallet) {
          challenge
          instruction
          signature
          slot
          blockTime
          arguments
          accounts
        }
      }
    `,
    { wallet },
  );
  return data.walletChallenges;
}
