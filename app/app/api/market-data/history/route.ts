import { coingecko } from "../../../../lib/coingecko/server";
import { createLimiter, handleMarketData } from "../../../../lib/coingecko/routes";

export const runtime = "nodejs";
const allow = createLimiter();

/** Daily CoinGecko price history for price markets; see lib/coingecko/routes.ts. */
export function GET(request: Request) {
  return handleMarketData("history", request, coingecko(), allow);
}
