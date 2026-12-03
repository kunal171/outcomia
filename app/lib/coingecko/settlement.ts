/** Picks the settlement price out of CoinGecko responses, exactly as a price
 * market's rules describe it (see price-reference.ts). Pure, so the server
 * route, the market page and the tests all agree. */
import { decimalFromNumber } from "./decimal";
import {
  COIN_LOOKBACK_SECONDS,
  HOUR_SECONDS,
  POOL_LOOKBACK_SECONDS,
} from "./price-reference";

export interface SettlementPoint {
  /** Unix seconds of the point or candle used. */
  timestamp: number;
  priceUsd: string;
}

const finitePrice = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0;

/** From `/coins/{id}/market_chart/range`: the point at exactly the
 * observation time, else the latest one in the hour before it. */
export function coinSettlement(
  body: unknown,
  observation: number,
): SettlementPoint | null {
  const prices = (body as { prices?: unknown } | null)?.prices;
  if (!Array.isArray(prices)) throw new Error("Invalid CoinGecko chart");
  const target = observation * 1000;
  const earliest = (observation - COIN_LOOKBACK_SECONDS) * 1000;
  let best: [number, number] | null = null;
  for (const row of prices) {
    if (!Array.isArray(row)) continue;
    const [ms, price] = row as unknown[];
    if (typeof ms !== "number" || !finitePrice(price)) continue;
    if (ms < earliest || ms > target) continue;
    if (!best || ms > best[0]) best = [ms, price];
  }
  return best
    ? {
        timestamp: Math.floor(best[0] / 1000),
        priceUsd: decimalFromNumber(best[1]),
      }
    : null;
}

/** From a pool's hourly OHLCV: the close of the candle opening one hour
 * before the observation time, else the latest close in the day before. */
export function poolSettlement(
  body: unknown,
  observation: number,
): SettlementPoint | null {
  const list = (
    body as { data?: { attributes?: { ohlcv_list?: unknown } } } | null
  )?.data?.attributes?.ohlcv_list;
  if (!Array.isArray(list)) throw new Error("Invalid CoinGecko OHLCV");
  const last = observation - HOUR_SECONDS;
  const earliest = observation - POOL_LOOKBACK_SECONDS;
  let best: [number, number] | null = null;
  for (const row of list) {
    if (!Array.isArray(row) || row.length < 5) continue;
    const open = row[0];
    const close = row[4];
    if (typeof open !== "number" || !finitePrice(close)) continue;
    if (open < earliest || open > last) continue;
    if (!best || open > best[0]) best = [open, close];
  }
  return best
    ? { timestamp: best[0] + HOUR_SECONDS, priceUsd: decimalFromNumber(best[1]) }
    : null;
}

/** A price series for a chart: [unix seconds, decimal USD] oldest first. */
export type PriceSeries = [number, string][];

export function coinSeries(body: unknown): PriceSeries {
  const prices = (body as { prices?: unknown } | null)?.prices;
  if (!Array.isArray(prices)) throw new Error("Invalid CoinGecko chart");
  return prices
    .filter(
      (row): row is [number, number] =>
        Array.isArray(row) && typeof row[0] === "number" && finitePrice(row[1]),
    )
    .map(([ms, price]): [number, string] => [
      Math.floor(ms / 1000),
      decimalFromNumber(price),
    ])
    .sort((a, b) => a[0] - b[0]);
}

export function poolSeries(body: unknown): PriceSeries {
  const list = (
    body as { data?: { attributes?: { ohlcv_list?: unknown } } } | null
  )?.data?.attributes?.ohlcv_list;
  if (!Array.isArray(list)) throw new Error("Invalid CoinGecko OHLCV");
  return list
    .filter(
      (row): row is number[] =>
        Array.isArray(row) &&
        typeof row[0] === "number" &&
        finitePrice(row[4]),
    )
    .map((row): [number, string] => [
      row[0] + HOUR_SECONDS,
      decimalFromNumber(row[4]),
    ])
    .sort((a, b) => a[0] - b[0]);
}

/** Percentage change over the last 24 hours of a series, if it reaches back. */
export function change24h(series: PriceSeries): number | null {
  if (series.length < 2) return null;
  const [lastTs, lastPrice] = series[series.length - 1];
  const dayAgo = series.find(([ts]) => ts >= lastTs - 24 * HOUR_SECONDS);
  if (!dayAgo || dayAgo[0] === lastTs) return null;
  const from = Number(dayAgo[1]);
  return from > 0 ? ((Number(lastPrice) - from) / from) * 100 : null;
}
