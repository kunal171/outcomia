/** Markets the list just loaded, kept briefly so opening one can show its
 * header straight away while the market page fetches fresh data. The cache is
 * in memory only, per tab, and never replaces the fresh read. */

/** How long a listed market may stand in for a fresh read. */
export const MARKET_CACHE_TTL_MS = 60_000;
/** The most markets kept; the oldest are dropped first. */
export const MARKET_CACHE_LIMIT = 500;

/** The fields the list and the market page share. */
export interface CachedMarketRow {
  address: { toBase58(): string };
}

type Entry<T> = { row: Readonly<T>; at: number };

const entries = new Map<string, Entry<CachedMarketRow>>();

/** Stores `rows` as listed at `now`. Rows are copied and frozen. */
export function rememberMarkets<T extends CachedMarketRow>(
  rows: readonly T[],
  now: number = Date.now(),
): void {
  for (const row of rows) {
    const id = row.address.toBase58();
    entries.delete(id);
    entries.set(id, { row: Object.freeze({ ...row }), at: now });
  }
  while (entries.size > MARKET_CACHE_LIMIT) {
    const oldest = entries.keys().next().value;
    if (oldest === undefined) break;
    entries.delete(oldest);
  }
}

/** The market listed at `address` within the TTL, otherwise null. */
export function recentMarket<T extends CachedMarketRow>(
  address: string,
  now: number = Date.now(),
): Readonly<T> | null {
  const entry = entries.get(address);
  if (!entry) return null;
  if (now - entry.at >= MARKET_CACHE_TTL_MS) {
    entries.delete(address);
    return null;
  }
  return entry.row as Readonly<T>;
}

/** Drops every cached market, for example after a network change. */
export function forgetMarkets(): void {
  entries.clear();
}
