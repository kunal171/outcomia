import { graphql } from "./client";
import type { PlatformStats } from "../platform-stats";

export async function getPlatformStats() {
  const data = await graphql<{ platformStats: PlatformStats }>(`
    {
      platformStats {
        users
        newUsers24h
        profiles
        traders
        traders24h
        trades
        trades24h
        predictionMarkets
        spotMarkets
        openMarkets
        resolvedMarkets
        callouts
        calloutsAccepted
        clubs
        firstTradeAt
        slot
        volume {
          mint
          decimals
          symbol
          volume
          volume24h
          trades
        }
        daily {
          day
          mint
          volume
          trades
          traders
        }
      }
    }
  `);
  return data.platformStats;
}
