import { coingecko } from "../../../lib/coingecko/server";
import { usdPrices } from "../../../lib/prices/server";

export const runtime = "nodejs";

/** USD prices for portfolio P&L. The short cache limits repeated provider reads. */
export async function GET() {
  const result = await usdPrices(process.env, coingecko());
  return Response.json(result, {
    headers: { "cache-control": "public, max-age=30, s-maxage=30" },
  });
}
