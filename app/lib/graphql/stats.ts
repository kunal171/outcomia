import type { PlatformStats } from "../platform-stats";
import { getPublicSnapshot } from "./public-reads";

export const PLATFORM_STATS_QUERY = `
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
`;

export function getPlatformStats(signal: AbortSignal) {
  return getPublicSnapshot<PlatformStats>("stats", signal);
}
