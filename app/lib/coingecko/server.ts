/** Server-only CoinGecko client. The API key never reaches the browser: the
 * app calls /api/market-data/*, which calls this with fixed, validated paths.
 *
 * Plans (docs.coingecko.com/reference/authentication):
 *   pro  (Analyst and other paid plans): pro-api.coingecko.com, x-cg-pro-api-key
 *   demo (free key):                      api.coingecko.com,     x-cg-demo-api-key
 *   none (no key): the public API, and GeckoTerminal's public API for onchain
 *   data. Rate limits are low there, so callers must cope with "unavailable". */
import {
  HOUR_SECONDS,
  isCoinId,
  isSolanaAddress,
  isTopOfHour,
  POOL_LOOKBACK_SECONDS,
  SETTLEMENT_DELAY_SECONDS,
  COIN_LOOKBACK_SECONDS,
  type PriceAsset,
  type PriceSource,
} from "./price-reference";
import {
  change24h,
  coinSeries,
  coinSettlement,
  poolSeries,
  poolSettlement,
  type PriceSeries,
  type SettlementPoint,
} from "./settlement";
import { budgetFromEnv, type UpstreamBudget } from "./budget";
import { normalizeDaily, type DailySeries } from "./history";
import { decimalFromNumber } from "./decimal";

/** CoinGecko's first daily prices (BTC) are from 28 April 2013. */
const HISTORY_START = 1_367_107_200;
const HISTORY_TTL_MS = 6 * 60 * 60_000;

export type CoinGeckoPlan = "pro" | "demo" | "public";

export interface CoinGeckoConfig {
  plan: CoinGeckoPlan;
  /** Root for /coins, /search, /simple. */
  apiRoot: string;
  /** Root for onchain paths such as /networks/solana/pools/... */
  onchainRoot: string;
  headers: Record<string, string>;
}

type Env = Record<string, string | undefined>;

export function coingeckoConfig(env: Env): CoinGeckoConfig {
  const key = env.COINGECKO_API_KEY?.trim();
  const requested = env.COINGECKO_API_PLAN?.trim().toLowerCase();
  if (key && requested !== "demo") {
    const apiRoot = "https://pro-api.coingecko.com/api/v3";
    return {
      plan: "pro",
      apiRoot,
      onchainRoot: `${apiRoot}/onchain`,
      headers: { "x-cg-pro-api-key": key },
    };
  }
  if (key) {
    const apiRoot = "https://api.coingecko.com/api/v3";
    return {
      plan: "demo",
      apiRoot,
      onchainRoot: `${apiRoot}/onchain`,
      headers: { "x-cg-demo-api-key": key },
    };
  }
  return {
    plan: "public",
    apiRoot: "https://api.coingecko.com/api/v3",
    onchainRoot: "https://api.geckoterminal.com/api/v2",
    headers: {},
  };
}

export class CoinGeckoUnavailable extends Error {
  constructor(readonly status: number | null) {
    super(
      status === 429
        ? "CoinGecko rate limit reached"
        : "CoinGecko is unavailable",
    );
    this.name = "CoinGeckoUnavailable";
  }
}

export interface SearchResult {
  asset: PriceAsset;
  /** Small logo URL from CoinGecko, if any. */
  image: string | null;
  rank: number | null;
}

export interface Quote {
  priceUsd: string;
  change24h: number | null;
  /** Hourly closes for the last 7 days, oldest first. */
  series: PriceSeries;
  /** Unix seconds of the latest price. */
  at: number;
}

export type Settlement =
  | { status: "pending"; availableAt: number }
  | { status: "settled"; point: SettlementPoint }
  | { status: "missing" };

const MAX_CACHE = 500;
const TIMEOUT_MS = 8000;

interface Entry {
  until: number;
  value: Promise<unknown>;
}

export function createCoinGecko(
  env: Env,
  transport: typeof fetch = fetch,
  now: () => number = Date.now,
  allowUpstream: UpstreamBudget = budgetFromEnv(env),
) {
  const config = coingeckoConfig(env);
  const cache = new Map<string, Entry>();

  /** GET a JSON body, cached for `ttlMs`. Concurrent callers share one
   * request; failures are not cached. */
  function get(url: string, ttlMs: number, timeoutMs = TIMEOUT_MS): Promise<unknown> {
    const hit = cache.get(url);
    if (hit && hit.until > now()) return hit.value;
    const value = (async () => {
      // Over budget reads like a rate limit: callers already show "unavailable".
      if (!(await allowUpstream())) throw new CoinGeckoUnavailable(429);
      let response: Response;
      try {
        response = await transport(url, {
          headers: { accept: "application/json", ...config.headers },
          redirect: "error",
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch {
        throw new CoinGeckoUnavailable(null);
      }
      if (response.status === 404) return null;
      if (!response.ok) throw new CoinGeckoUnavailable(response.status);
      return response.json();
    })();
    if (cache.size >= MAX_CACHE) cache.delete(cache.keys().next().value!);
    cache.set(url, { until: now() + ttlMs, value });
    value.catch(() => {
      if (cache.get(url)?.value === value) cache.delete(url);
    });
    return value;
  }

  const api = (path: string, params: Record<string, string | number>) => {
    const url = new URL(config.apiRoot + path);
    for (const [k, v] of Object.entries(params))
      url.searchParams.set(k, String(v));
    return url.toString();
  };
  const onchain = (path: string, params: Record<string, string | number>) => {
    const url = new URL(config.onchainRoot + path);
    for (const [k, v] of Object.entries(params))
      url.searchParams.set(k, String(v));
    return url.toString();
  };

  /** One current USD request for the configured CoinGecko coin IDs. */
  async function spotUsd(coinIds: readonly string[]) {
    const ids = [...new Set(coinIds.filter(isCoinId))].sort();
    const quotes: Record<string, { usd: string; publishTime: number }> = Object.create(null);
    if (!ids.length) return quotes;
    const response = await get(
      api("/simple/price", {
        ids: ids.join(","),
        vs_currencies: "usd",
        include_last_updated_at: "true",
        precision: "full",
      }),
      30_000,
      3000,
    );
    const body = response as Record<string, { usd?: unknown; last_updated_at?: unknown }> | null;
    for (const id of ids) {
      const record = body?.[id];
      if (typeof record?.usd !== "number" || !Number.isFinite(record.usd) || record.usd <= 0 ||
          typeof record.last_updated_at !== "number" || !Number.isSafeInteger(record.last_updated_at)) continue;
      quotes[id] = { usd: decimalFromNumber(record.usd), publishTime: record.last_updated_at };
    }
    return quotes;
  }

  /** A Solana mint: its CoinGecko coin when it has one (aggregated price
   * across venues), otherwise the token through its deepest pool. */
  async function solanaToken(address: string): Promise<SearchResult | null> {
    const [token, pools] = await Promise.all([
      get(onchain(`/networks/solana/tokens/${address}`, {}), 10 * 60_000),
      get(
        onchain(`/networks/solana/tokens/${address}/pools`, { page: 1 }),
        10 * 60_000,
      ),
    ]);
    const attrs = (token as { data?: { attributes?: Record<string, unknown> } })
      ?.data?.attributes;
    if (!attrs) return null;
    const symbol = String(attrs.symbol ?? "")
      .trim()
      .slice(0, 64);
    const name = String(attrs.name ?? "")
      .trim()
      .slice(0, 64);
    if (!symbol || !name) return null;
    const image =
      typeof attrs.image_url === "string" &&
      attrs.image_url.startsWith("https://")
        ? attrs.image_url
        : null;
    if (isCoinId(attrs.coingecko_coin_id))
      return {
        asset: { kind: "coin", coinId: attrs.coingecko_coin_id, symbol, name },
        image,
        rank: null,
      };
    const list = (pools as { data?: unknown[] } | null)?.data ?? [];
    const top = list
      .map((p) => (p as { attributes?: Record<string, unknown> }).attributes)
      .filter((a) => a && isSolanaAddress(a.address))
      .sort(
        (a, b) =>
          Number(b!.reserve_in_usd ?? 0) - Number(a!.reserve_in_usd ?? 0),
      )[0];
    if (!top) return null;
    return {
      asset: {
        kind: "solana-token",
        tokenAddress: address,
        poolAddress: top.address as string,
        symbol,
        name,
      },
      image,
      rank: null,
    };
  }

  async function search(query: string): Promise<SearchResult[]> {
    const q = query.trim();
    if (isSolanaAddress(q)) {
      const token = await solanaToken(q);
      return token ? [token] : [];
    }
    const body = (await get(api("/search", { query: q }), 10 * 60_000)) as {
      coins?: Record<string, unknown>[];
    } | null;
    return (body?.coins ?? [])
      .filter((c) => isCoinId(c.id) && c.symbol && c.name)
      .slice(0, 8)
      .map((c) => ({
        asset: {
          kind: "coin" as const,
          coinId: c.id as string,
          symbol: String(c.symbol).slice(0, 64),
          name: String(c.name).slice(0, 64),
        },
        image:
          typeof c.thumb === "string" && c.thumb.startsWith("https://")
            ? c.thumb
            : null,
        rank: typeof c.market_cap_rank === "number" ? c.market_cap_rank : null,
      }));
  }

  /** Seven days of hourly prices and the latest one. */
  async function quote(asset: PriceSource): Promise<Quote | null> {
    const body =
      asset.kind === "coin"
        ? await get(
            api(`/coins/${asset.coinId}/market_chart`, {
              vs_currency: "usd",
              days: 7,
              precision: "full",
            }),
            60_000,
          )
        : await get(
            onchain(`/networks/solana/pools/${asset.poolAddress}/ohlcv/hour`, {
              aggregate: 1,
              limit: 168,
              currency: "usd",
              token: asset.tokenAddress,
              include_empty_intervals: "true",
            }),
            60_000,
          );
    if (body === null) return null;
    const series = asset.kind === "coin" ? coinSeries(body) : poolSeries(body);
    if (!series.length) return null;
    const [at, priceUsd] = series[series.length - 1];
    return { priceUsd, change24h: change24h(series), series, at };
  }

  /** One price a day for as far back as CoinGecko has it: since 2013 for
   * the oldest coins, since the pool's first day (at most 1000 days) for
   * pools. The window ends at today's 00:00 UTC, so the URL, and so the
   * cache entry, is the same all day. */
  async function history(asset: PriceSource): Promise<DailySeries | null> {
    const today = Math.floor(now() / 86_400_000) * 86_400;
    const body =
      asset.kind === "coin"
        ? await get(
            api(`/coins/${asset.coinId}/market_chart/range`, {
              vs_currency: "usd",
              from: HISTORY_START,
              to: today,
            }),
            HISTORY_TTL_MS,
          )
        : await get(
            onchain(`/networks/solana/pools/${asset.poolAddress}/ohlcv/day`, {
              aggregate: 1,
              before_timestamp: today,
              limit: 1000,
              currency: "usd",
              token: asset.tokenAddress,
            }),
            HISTORY_TTL_MS,
          );
    if (body === null) return null;
    const series =
      asset.kind === "coin"
        ? coinSeries(body).map(([ts, price]): [number, number] => [ts, Number(price)])
        : poolSeries(body).map(([ts, price]): [number, number] => [
            // poolSeries adds an hour to each candle's open (it is written
            // for hourly candles); a day candle is named by its open.
            ts - HOUR_SECONDS,
            Number(price),
          ]);
    const daily = normalizeDaily(series);
    return daily.length ? daily : null;
  }

  /** The settlement price the market's rules name, once it is final. */
  async function settlement(
    asset: PriceSource,
    observation: number,
  ): Promise<Settlement> {
    if (!isTopOfHour(observation)) throw new Error("Invalid observation time");
    const availableAt = observation + SETTLEMENT_DELAY_SECONDS;
    if (Math.floor(now() / 1000) < availableAt)
      return { status: "pending", availableAt };
    // Re-read every 10 minutes: a point at exactly the observation time is
    // final (the route then lets the edge keep it for a day), but a fallback
    // point or a gap could still be filled in.
    const ttl = 10 * 60_000;
    const body =
      asset.kind === "coin"
        ? await get(
            api(`/coins/${asset.coinId}/market_chart/range`, {
              vs_currency: "usd",
              from: observation - COIN_LOOKBACK_SECONDS,
              to: observation,
              precision: "full",
            }),
            ttl,
          )
        : await get(
            onchain(`/networks/solana/pools/${asset.poolAddress}/ohlcv/hour`, {
              aggregate: 1,
              before_timestamp: observation,
              limit: POOL_LOOKBACK_SECONDS / HOUR_SECONDS,
              currency: "usd",
              token: asset.tokenAddress,
              include_empty_intervals: "true",
            }),
            ttl,
          );
    if (body === null) return { status: "missing" };
    const point =
      asset.kind === "coin"
        ? coinSettlement(body, observation)
        : poolSettlement(body, observation);
    return point ? { status: "settled", point } : { status: "missing" };
  }

  return { config, search, quote, spotUsd, settlement, history };
}

export type CoinGeckoClient = ReturnType<typeof createCoinGecko>;

let shared: CoinGeckoClient | null = null;
/** One client per server instance, so its cache is shared across requests. */
export function coingecko(): CoinGeckoClient {
  shared ??= createCoinGecko(process.env);
  return shared;
}
