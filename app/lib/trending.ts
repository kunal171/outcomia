/** Trending markets: what the last day (or week) of activity says is hot.
 * Pure helpers shared by the API route, the page and the tests. */

export type TrendingWindow = "24h" | "7d";
export const TRENDING_WINDOWS: TrendingWindow[] = ["24h", "7d"];

/** One market's activity over the window, before scoring. */
export type TrendingActivity = {
  market: string;
  kind: string;
  title: string | null;
  mint: string;
  symbol: string | null;
  decimals: number;
  /** Quote volume in the collateral's smallest unit. */
  volume: string;
  trades: number;
  traders: number;
  views: number;
};

export type TrendingRow = TrendingActivity & {
  rank: number;
  /** 0–100: how hot the market is next to the hottest one. */
  heat: number;
  /** Latest YES chance (binary markets), 0–1. */
  price: number | null;
  /** Change in YES chance over the window, in percentage points. */
  change: number | null;
  /** Hourly (24h) or daily (7d) YES chances, oldest first. */
  spark: number[];
};

export type TrendingResponse = {
  window: TrendingWindow;
  updatedAt: number;
  rows: TrendingRow[];
};

/** How much each signal counts. Volume leads, but a market many different
 * people trade or open beats one whale moving size alone. */
export const WEIGHTS = { volume: 0.4, traders: 0.25, trades: 0.15, views: 0.2 };

/** Volume in whole tokens. Devnet collateral is dollar-like test tokens, so
 * tokens are compared one to one. */
export function tokens(atoms: string, decimals: number): number {
  const n = Number(atoms);
  return Number.isFinite(n) ? n / 10 ** Math.max(0, decimals) : 0;
}

/** A value's place between 0 and the largest one, on a log scale so a single
 * big trade does not flatten everything else. */
function share(value: number, largest: number): number {
  if (!(largest > 0) || !(value > 0)) return 0;
  return Math.log1p(value) / Math.log1p(largest);
}

/** Scores and ranks markets; the hottest gets heat 100. Ties keep volume
 * order, then address, so the list is stable between refreshes. */
export function rankTrending(
  rows: TrendingActivity[],
  limit = 20,
): (TrendingActivity & { rank: number; heat: number; score: number })[] {
  const max = {
    volume: Math.max(0, ...rows.map((r) => tokens(r.volume, r.decimals))),
    traders: Math.max(0, ...rows.map((r) => r.traders)),
    trades: Math.max(0, ...rows.map((r) => r.trades)),
    views: Math.max(0, ...rows.map((r) => r.views)),
  };
  const scored = rows.map((r) => {
    const volume = tokens(r.volume, r.decimals);
    const score =
      WEIGHTS.volume * share(volume, max.volume) +
      WEIGHTS.traders * share(r.traders, max.traders) +
      WEIGHTS.trades * share(r.trades, max.trades) +
      WEIGHTS.views * share(r.views, max.views);
    return { ...r, score, volumeTokens: volume };
  });
  scored.sort(
    (a, b) =>
      b.score - a.score ||
      b.volumeTokens - a.volumeTokens ||
      a.market.localeCompare(b.market),
  );
  const top = scored[0]?.score ?? 0;
  return scored
    .filter((r) => r.score > 0)
    .slice(0, limit)
    .map(({ volumeTokens: _, ...r }, i) => ({
      ...r,
      rank: i + 1,
      heat: top > 0 ? Math.max(4, Math.round((r.score / top) * 100)) : 0,
    }));
}

/** Merges the same market seen under several mints (it cannot be, but the
 * indexer answers per mint) and adds page views. */
export function withViews(
  rows: Omit<TrendingActivity, "views">[],
  views: Map<string, number>,
): TrendingActivity[] {
  const seen = new Map<string, TrendingActivity>();
  for (const r of rows)
    if (!seen.has(r.market))
      seen.set(r.market, { ...r, views: views.get(r.market) ?? 0 });
  return [...seen.values()];
}

/** Hour (24h window) or day (7d window) buckets view counts are kept in. */
export function viewBuckets(
  window: TrendingWindow,
  now = Date.now(),
): string[] {
  const hour = Math.floor(now / 3_600_000);
  if (window === "24h")
    return Array.from({ length: 24 }, (_, i) => `h${hour - i}`);
  const day = Math.floor(now / 86_400_000);
  return Array.from({ length: 7 }, (_, i) => `d${day - i}`);
}

/** The buckets a view made now counts in. */
export function currentBuckets(now = Date.now()): string[] {
  return [
    `h${Math.floor(now / 3_600_000)}`,
    `d${Math.floor(now / 86_400_000)}`,
  ];
}

/** A Solana address as base58, without decoding it. */
export function isAddress(value: unknown): value is string {
  return (
    typeof value === "string" && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value)
  );
}

/** Chances from hourly or daily closes: the last value at or before each
 * step, carried forward, so a quiet hour keeps the previous price. */
export function sparkline(
  closes: { time: number; value: number }[],
  from: number,
  to: number,
  step: number,
): number[] {
  const sorted = [...closes].sort((a, b) => a.time - b.time);
  const out: number[] = [];
  let i = 0;
  let last: number | null = null;
  for (let t = from; t <= to; t += step) {
    while (i < sorted.length && sorted[i].time <= t) last = sorted[i++].value;
    if (last !== null) out.push(last);
  }
  return out;
}

export type TrendingReason = "moving" | "crowd" | "watched" | "volume";

/** Price move, in percentage points, that reads as "moving fast". */
export const MOVING_POINTS = 5;

/** The one thing that stands out about a market in the list: a big price
 * move, or leading the list on traders, views or volume. Null when nothing
 * does, so tags stay rare enough to mean something. */
export function trendingReason(
  row: TrendingActivity & { change?: number | null },
  rows: TrendingActivity[],
): TrendingReason | null {
  if (row.change != null && Math.abs(row.change) >= MOVING_POINTS)
    return "moving";
  const leads = (pick: (r: TrendingActivity) => number) => {
    const value = pick(row);
    return value > 0 && rows.every((r) => r === row || pick(r) < value);
  };
  if (rows.length < 2) return null;
  if (leads((r) => r.traders)) return "crowd";
  if (leads((r) => r.views)) return "watched";
  if (leads((r) => tokens(r.volume, r.decimals))) return "volume";
  return null;
}
