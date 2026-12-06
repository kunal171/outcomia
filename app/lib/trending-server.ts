/** Server side of Trending: activity from the indexer, page views and a
 * short cache in Redis (Upstash REST). Server only. */
import { createHash } from "node:crypto";
import { PublicKey } from "@solana/web3.js";
import { liveMarketPda } from "./gameday-live";
import { clientIdentityHeaders } from "./graphql/proxy";
import { visibleMarket } from "./market-visibility";
import { PROGRAM_ID } from "./solana";
import {
  currentBuckets,
  rankTrending,
  sparkline,
  viewBuckets,
  withViews,
  type TrendingResponse,
  type TrendingRow,
  type TrendingWindow,
} from "./trending";

/** A fresh list is computed at most this often. */
const CACHE_SECONDS = 60;
/** One visitor's views of one market count once per this many seconds. */
const VIEW_DEDUPE_SECONDS = 30 * 60;
/** Mints and markets read per refresh. */
const MAX_MINTS = 4;
const PER_MINT = 30;
/** Rows that get a price line. */
const PRICED = 12;

/** Keys are kept apart per deployment, so local and preview runs never move
 * the production list. */
function prefix(): string {
  return `trending:v1:${process.env.VERCEL_ENV ?? "local"}`;
}

function redisConfig(): { url: string; token: string } | null {
  const url = process.env.UPSTASH_REDIS_REST_URL?.trim().replace(/\/$/, "");
  const token = process.env.UPSTASH_REDIS_REST_TOKEN?.trim();
  return url && token ? { url, token } : null;
}

/** Runs Redis commands in one round trip; null when Redis is not set up or
 * does not answer within a second (Trending then works without views). */
async function redis(
  commands: (string | number)[][],
): Promise<unknown[] | null> {
  const config = redisConfig();
  if (!config) return null;
  try {
    const response = await fetch(`${config.url}/pipeline`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${config.token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(commands),
      cache: "no-store",
      signal: AbortSignal.timeout(1000),
    });
    if (!response.ok) return null;
    const results = (await response.json()) as {
      result?: unknown;
      error?: string;
    }[];
    return results.map((r) => (r.error ? null : r.result));
  } catch {
    return null;
  }
}

async function indexer<T>(
  request: Request,
  query: string,
  variables: Record<string, unknown>,
): Promise<T | null> {
  const endpoint = process.env.INDEXER_API_URL;
  if (!endpoint) return null;
  try {
    const response = await fetch(`${endpoint.replace(/\/$/, "")}/graphql`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: new URL(request.url).origin,
        ...clientIdentityHeaders(request, process.env.INDEXER_PROXY_SECRET),
      },
      body: JSON.stringify({ query, variables }),
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) return null;
    const body = (await response.json()) as { data?: T; errors?: unknown };
    return body.errors ? null : (body.data ?? null);
  } catch {
    return null;
  }
}

type Mint = { mint: string; decimals: number | null; symbol: string | null };
type MarketActivity = {
  market: string;
  kind: string;
  title: string | null;
  volume: string;
  trades: number;
  traders: number;
};

/** Seeds of public markets. Club markets have the same account layout under
 * club seeds, so the address is the only way to tell them apart. */
const PUBLIC_SEED: Record<string, string> = {
  BINARY: "prediction_market",
  MULTI: "multi_market",
};

/** Markets per rawAccounts query: each is sent with its GameDay live
 * account address, and the indexer takes at most 100 addresses. */
const RAW_CHUNK = 50;

/** Only markets the public lists show: no smoke tests (see market-visibility),
 * no club markets and no GameDay live markets (the in-play sub-markets of a
 * match, which have a LiveMarket account). A market's id is the first field
 * after the 8-byte account discriminator; a market is kept only at its public
 * address. Any market that cannot be read is left out. */
async function publicOnly<T extends MarketActivity>(
  request: Request,
  rows: T[],
): Promise<T[]> {
  const shown = rows.filter(
    (r) => r.kind in PUBLIC_SEED && visibleMarket(r.market, r.title ?? ""),
  );
  const addresses = [...new Set(shown.map((r) => r.market))];
  const chunks = Array.from(
    { length: Math.ceil(addresses.length / RAW_CHUNK) },
    (_, i) => addresses.slice(i * RAW_CHUNK, (i + 1) * RAW_CHUNK),
  );
  const raw = await Promise.all(
    chunks.map((chunk) =>
      indexer<{ rawAccounts: ({ rawBase64: string } | null)[] }>(
        request,
        "query ($addresses: [String!]!) { rawAccounts(addresses: $addresses) }",
        {
          addresses: [
            ...chunk,
            ...chunk.map((a) => liveMarketPda(new PublicKey(a)).toBase58()),
          ],
        },
      ),
    ),
  );
  const ids = new Map<string, Buffer>();
  const live = new Set<string>();
  chunks.forEach((chunk, c) =>
    chunk.forEach((address, i) => {
      const accounts = raw[c]?.rawAccounts;
      const account = accounts?.[i];
      const data = account ? Buffer.from(account.rawBase64, "base64") : null;
      if (data && data.length >= 40) ids.set(address, data.subarray(8, 40));
      if (accounts?.[chunk.length + i]) live.add(address);
    }),
  );
  return shown.filter((r) => {
    if (live.has(r.market)) return false;
    const id = ids.get(r.market);
    if (!id) return false;
    const [canonical] = PublicKey.findProgramAddressSync(
      [Buffer.from(PUBLIC_SEED[r.kind]), id],
      PROGRAM_ID,
    );
    return canonical.toBase58() === r.market;
  });
}

/** View counts per market over the window, from Redis. */
async function views(window: TrendingWindow): Promise<Map<string, number>> {
  const keys = viewBuckets(window).map((b) => `${prefix()}:views:${b}`);
  const [result] =
    (await redis([["ZUNION", keys.length, ...keys, "WITHSCORES"]])) ?? [];
  const counts = new Map<string, number>();
  if (Array.isArray(result))
    for (let i = 0; i + 1 < result.length; i += 2)
      counts.set(String(result[i]), Number(result[i + 1]) || 0);
  return counts;
}

/** YES chance over the window for one binary market, from candles. */
async function priceLine(
  request: Request,
  market: string,
  decimals: number,
  window: TrendingWindow,
): Promise<{ price: number | null; change: number | null; spark: number[] }> {
  const step = window === "24h" ? 3600 : 86_400;
  const span = window === "24h" ? 86_400 : 7 * 86_400;
  const to = Math.floor(Date.now() / 1000);
  // Look further back so a quiet start still has the price it held.
  const from = to - span - 30 * 86_400;
  const engine =
    process.env.NEXT_PUBLIC_SHARED_BALANCES_ENABLED === "true"
      ? "SHARED_BINARY"
      : "LEGACY_BINARY";
  const data = await indexer<{
    candles: { candles: { time: string; close: string }[] };
  }>(
    request,
    `query ($market: String!, $engine: String!, $from: String!, $to: String!, $interval: Int!) {
      candles(market: $market, engine: $engine, outcome: "0", interval: $interval, from: $from, to: $to) {
        candles { time close }
      }
    }`,
    { market, engine, from: String(from), to: String(to), interval: step },
  );
  const closes = (data?.candles.candles ?? []).map((c) => ({
    time: Number(c.time),
    value: Number(c.close) / 10 ** decimals,
  }));
  const spark = sparkline(closes, to - span, to, step);
  if (!spark.length) return { price: null, change: null, spark };
  const price = spark.at(-1)!;
  return { price, change: (price - spark[0]) * 100, spark };
}

/** The collateral mints change rarely, so one list serves many refreshes and
 * saves a round trip before the per-mint queries. */
const MINTS_SECONDS = 60 * 60;
let mintCache: { at: number; value: Mint[] } | null = null;

async function leaderboardMints(request: Request): Promise<Mint[]> {
  if (mintCache && Date.now() - mintCache.at < MINTS_SECONDS * 1000)
    return mintCache.value;
  const value = (
    await indexer<{ leaderboardMints: Mint[] }>(
      request,
      "{ leaderboardMints { mint decimals symbol } }",
      {},
    )
  )?.leaderboardMints.slice(0, MAX_MINTS);
  if (value?.length) mintCache = { at: Date.now(), value };
  return value ?? mintCache?.value ?? [];
}

async function compute(
  request: Request,
  window: TrendingWindow,
): Promise<TrendingResponse> {
  const period = window === "24h" ? "DAY" : "WEEK";
  const mints = await leaderboardMints(request);
  const [perMint, counts] = await Promise.all([
    Promise.all(
      mints.map(async (m) => {
        const data = await indexer<{ marketLeaderboard: MarketActivity[] }>(
          request,
          `query ($period: Period!, $mint: String!, $first: Int) {
            marketLeaderboard(period: $period, mint: $mint, first: $first) {
              market kind title volume trades traders
            }
          }`,
          { period, mint: m.mint, first: PER_MINT },
        );
        return (data?.marketLeaderboard ?? [])
          .filter((r) => r.kind === "BINARY" || r.kind === "MULTI")
          .map((r) => ({
            ...r,
            mint: m.mint,
            symbol: m.symbol,
            decimals: m.decimals ?? 6,
          }));
      }),
    ),
    views(window),
  ]);
  const candidates = await publicOnly(request, perMint.flat());
  const ranked = rankTrending(withViews(candidates, counts));
  const rows: TrendingRow[] = await Promise.all(
    ranked.map(async ({ score: _, ...r }) => {
      const line =
        r.kind === "BINARY" && r.rank <= PRICED
          ? await priceLine(request, r.market, r.decimals, window)
          : { price: null, change: null, spark: [] };
      return { ...r, ...line };
    }),
  );
  return { window, updatedAt: Date.now(), rows };
}

/** How long a computed list is kept for serving while a newer one is made.
 * A list is computed from scratch (several seconds of indexer queries) only
 * when none is kept, so keep one well past any quiet spell: an old list is
 * shown at once and replaced on the page's next poll. */
const KEEP_SECONDS = 7 * 86_400;

const memory = new Map<string, TrendingResponse>();
const computing = new Map<string, Promise<TrendingResponse>>();

/** Bump the version when old cached lists must not be served again. */
function listKey(window: TrendingWindow) {
  // v3: GameDay live markets are left out.
  return `${prefix()}:list:v3:${window}`;
}

/** Computes and stores a fresh list. One computation per window at a time in
 * this process; a short Redis lock keeps other instances from piling on. */
export function refreshTrending(
  request: Request,
  window: TrendingWindow,
): Promise<TrendingResponse> {
  const key = listKey(window);
  const running = computing.get(key);
  if (running) return running;
  const job = (async () => {
    const value = await compute(request, window);
    memory.set(key, value);
    if (value.rows.length)
      await redis([
        ["SET", key, JSON.stringify(value), "EX", KEEP_SECONDS],
        ["DEL", `${key}:lock`],
      ]);
    return value;
  })().finally(() => computing.delete(key));
  computing.set(key, job);
  return job;
}

/** Starts a background refresh unless another instance already is. */
export async function refreshTrendingSoon(
  request: Request,
  window: TrendingWindow,
) {
  const key = listKey(window);
  if (computing.has(key)) return;
  const [locked] =
    (await redis([["SET", `${key}:lock`, "1", "NX", "EX", 30]])) ?? [];
  // No Redis: this process refreshes on its own.
  if (locked === null && redisConfig()) return;
  await refreshTrending(request, window).catch(() => undefined);
}

/** The ranked list. A copy under a minute old is served as is; an older one
 * is served too, marked stale so the caller refreshes it after responding.
 * Only a cold start waits for the indexer. */
export async function loadTrending(
  request: Request,
  window: TrendingWindow,
): Promise<{ value: TrendingResponse; stale: boolean }> {
  const key = listKey(window);
  const fresh = (v: TrendingResponse) =>
    Date.now() - v.updatedAt < CACHE_SECONDS * 1000;
  const local = memory.get(key);
  if (local && fresh(local)) return { value: local, stale: false };
  const [cached] = (await redis([["GET", key]])) ?? [];
  if (typeof cached === "string") {
    try {
      const value = JSON.parse(cached) as TrendingResponse;
      memory.set(key, value);
      return { value, stale: !fresh(value) };
    } catch {
      // Recompute below.
    }
  }
  if (local) return { value: local, stale: true };
  return { value: await refreshTrending(request, window), stale: false };
}

/** Views one visitor may record per minute, across all markets, so a
 * script cannot fill Redis with made-up addresses. */
const VIEWS_PER_MINUTE = 20;

const RECORD_VIEW = `
local used = redis.call("INCR", KEYS[4])
if used == 1 then redis.call("EXPIRE", KEYS[4], 60) end
if used > tonumber(ARGV[5]) then return -1 end
if redis.call("SET", KEYS[1], "1", "NX", "EX", ARGV[1]) then
  redis.call("ZINCRBY", KEYS[2], 1, ARGV[2])
  redis.call("EXPIRE", KEYS[2], ARGV[3])
  redis.call("ZINCRBY", KEYS[3], 1, ARGV[2])
  redis.call("EXPIRE", KEYS[3], ARGV[4])
  return 1
end
return 0`;

const hash = (text: string) =>
  createHash("sha256").update(text).digest("hex").slice(0, 24);

/** Counts one view of a market, once per visitor per half hour and at most
 * twenty a minute. Visitors are hashes; the IP itself is not stored. */
export async function recordView(request: Request, market: string) {
  const ip =
    request.headers.get("x-real-ip")?.trim() ||
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    "unknown";
  const [hour, day] = currentBuckets();
  await redis([
    [
      "EVAL",
      RECORD_VIEW,
      4,
      `${prefix()}:seen:${hash(`${ip}|${market}`)}`,
      `${prefix()}:views:${hour}`,
      `${prefix()}:views:${day}`,
      `${prefix()}:rate:${hash(ip)}`,
      VIEW_DEDUPE_SECONDS,
      market,
      25 * 3600,
      8 * 86_400,
      VIEWS_PER_MINUTE,
    ],
  ]);
}
