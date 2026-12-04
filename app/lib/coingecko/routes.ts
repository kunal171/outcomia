/** Request handling for /api/market-data/*: strict query validation, a small
 * per-client limit, and response caching. Kept out of the route files so it
 * can be tested without Next.js. */
import {
  isCoinId,
  isSolanaAddress,
  isTopOfHour,
  type PriceSource,
} from "./price-reference";
import type { CoinGeckoClient } from "./server";

const WINDOW_MS = 10_000;
const PER_WINDOW = 30;
const MAX_PEERS = 10_000;

/** Fixed-window request counter per client address. */
export function createLimiter(now: () => number = Date.now) {
  let window = -1;
  const peers = new Map<string, number>();
  return (request: Request): boolean => {
    const current = Math.floor(now() / WINDOW_MS);
    if (current !== window) {
      window = current;
      peers.clear();
    }
    const peer =
      request.headers.get("x-real-ip") ??
      request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ??
      "local";
    if (peers.size >= MAX_PEERS && !peers.has(peer)) return false;
    const count = (peers.get(peer) ?? 0) + 1;
    peers.set(peer, count);
    return count <= PER_WINDOW;
  };
}

const json = (status: number, body: unknown, maxAge = 0) =>
  Response.json(body, {
    status,
    headers: {
      "cache-control":
        maxAge > 0
          ? `public, max-age=${Math.min(maxAge, 60)}, s-maxage=${maxAge}, stale-while-revalidate=${maxAge}`
          : "no-store",
    },
  });

const unavailable = () =>
  json(503, { error: "Price data is unavailable right now. Try again shortly." });

/** `coin=<id>` or `token=<mint>&pool=<pool>`; anything else is null. */
export function sourceFromQuery(params: URLSearchParams): PriceSource | null {
  const coin = params.get("coin");
  if (coin !== null) return isCoinId(coin) ? { kind: "coin", coinId: coin } : null;
  const token = params.get("token");
  const pool = params.get("pool");
  return isSolanaAddress(token) && isSolanaAddress(pool)
    ? { kind: "solana-token", tokenAddress: token, poolAddress: pool }
    : null;
}

type Limiter = (request: Request) => boolean;
type Kind = "search" | "quote" | "settlement" | "history";

export async function handleMarketData(
  kind: Kind,
  request: Request,
  client: CoinGeckoClient,
  allow: Limiter,
): Promise<Response> {
  const params = new URL(request.url).searchParams;
  if (!allow(request))
    return json(429, { error: "Too many requests; try again shortly." });
  try {
    if (kind === "search") {
      const q = params.get("q")?.trim() ?? "";
      if (q.length < 2 || q.length > 64 || /[\u0000-\u001f]/.test(q))
        return json(400, { error: "Search for 2 to 64 characters." });
      return json(200, { results: await client.search(q) }, 600);
    }
    const source = sourceFromQuery(params);
    if (!source) return json(400, { error: "Unknown asset." });
    if (kind === "quote") {
      const quote = await client.quote(source);
      return quote ? json(200, quote, 60) : json(404, { error: "No price." });
    }
    if (kind === "history") {
      const series = await client.history(source);
      // Past days are final; a new day is added each midnight.
      return series
        ? json(200, { series }, 21_600)
        : json(404, { error: "No price history." });
    }
    const at = Number(params.get("at"));
    if (!isTopOfHour(at))
      return json(400, { error: "Observation time must be a UTC hour." });
    const settlement = await client.settlement(source, at);
    // Only a point at exactly the observation time is final for a day.
    const exact =
      settlement.status === "settled" && settlement.point.timestamp === at;
    return json(200, settlement, exact ? 86_400 : settlement.status === "pending" ? 60 : 600);
  } catch (error) {
    if ((error as { name?: unknown })?.name === "CoinGeckoUnavailable")
      return unavailable();
    console.error("market-data", kind, error);
    return unavailable();
  }
}
