import { coingecko } from "../../../../lib/coingecko/server";
import { createLimiter, handleMarketData } from "../../../../lib/coingecko/routes";

export const runtime = "nodejs";
const allow = createLimiter();

/** CoinGecko settlement for price markets; see lib/coingecko/routes.ts. */
export function GET(request: Request) {
  return handleMarketData("settlement", request, coingecko(), allow);
}
