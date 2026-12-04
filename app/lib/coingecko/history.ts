/** Price history for a price market's page: the same date in past years,
 * the observation month's range in past years, and how often the price
 * moved far enough over a period as long as the time left. Display only:
 * settlement never reads any of this. Pure, so it is tested directly. */

/** One price a day, oldest first: [unix seconds, USD]. */
export type DailySeries = [number, number][];

const DAY = 86_400;
const dayOf = (seconds: number) => Math.floor(seconds / DAY);

/** One price per UTC day (the first of the day), oldest first. */
export function normalizeDaily(series: DailySeries): DailySeries {
  const byDay = new Map<number, [number, number]>();
  for (const [ts, price] of series) {
    if (!Number.isFinite(ts) || !Number.isFinite(price) || price <= 0) continue;
    const day = dayOf(ts);
    const seen = byDay.get(day);
    if (!seen || ts < seen[0]) byDay.set(day, [ts, price]);
  }
  return [...byDay.values()].sort((a, b) => a[0] - b[0]);
}

export interface YearPrice {
  year: number;
  priceUsd: number;
}

/** The price on the observation's month and day in each earlier year that
 * has one, newest first. 29 February only matches leap years. */
export function sameDatePastYears(
  series: DailySeries,
  observation: number,
): YearPrice[] {
  const target = new Date(observation * 1000);
  const month = target.getUTCMonth();
  const date = target.getUTCDate();
  const out: YearPrice[] = [];
  for (const [ts, price] of series) {
    const d = new Date(ts * 1000);
    if (
      d.getUTCMonth() === month &&
      d.getUTCDate() === date &&
      d.getUTCFullYear() < target.getUTCFullYear()
    )
      out.push({ year: d.getUTCFullYear(), priceUsd: price });
  }
  return out.reverse();
}

export interface YearRange {
  year: number;
  lowUsd: number;
  highUsd: number;
  /** Days with a price in that month. */
  days: number;
}

/** Lowest and highest daily price in the observation's calendar month, for
 * each earlier year with at least `minDays` days of data, newest first. */
export function monthRangePastYears(
  series: DailySeries,
  observation: number,
  minDays = 20,
): YearRange[] {
  const target = new Date(observation * 1000);
  const month = target.getUTCMonth();
  const years = new Map<number, YearRange>();
  for (const [ts, price] of series) {
    const d = new Date(ts * 1000);
    const year = d.getUTCFullYear();
    if (d.getUTCMonth() !== month || year >= target.getUTCFullYear()) continue;
    const row = years.get(year);
    if (!row) years.set(year, { year, lowUsd: price, highUsd: price, days: 1 });
    else {
      row.lowUsd = Math.min(row.lowUsd, price);
      row.highUsd = Math.max(row.highUsd, price);
      row.days += 1;
    }
  }
  return [...years.values()]
    .filter((row) => row.days >= minDays)
    .sort((a, b) => b.year - a.year);
}

export interface BaseRate {
  /** Share of past windows that ended past the needed move, 0 to 1. */
  rate: number;
  /** Number of past windows looked at. */
  samples: number;
  horizonDays: number;
  /** Strike divided by the current price. */
  neededRatio: number;
  sinceYear: number;
}

/** Over every past window of `horizonDays` days, how often the price at the
 * end was strictly past `neededRatio` times the price at the start (above or
 * below, like the market). Null with fewer than `minSamples` windows. */
export function baseRate(
  series: DailySeries,
  currentUsd: number,
  strikeUsd: number,
  comparator: "above" | "below",
  horizonDays: number,
  minSamples = 60,
): BaseRate | null {
  if (
    !(currentUsd > 0) ||
    !(strikeUsd > 0) ||
    !Number.isInteger(horizonDays) ||
    horizonDays < 1
  )
    return null;
  const neededRatio = strikeUsd / currentUsd;
  const byDay = new Map(series.map(([ts, price]) => [dayOf(ts), price]));
  let samples = 0;
  let hits = 0;
  for (const [ts, start] of series) {
    const end = byDay.get(dayOf(ts) + horizonDays);
    if (end === undefined) continue;
    samples += 1;
    const ratio = end / start;
    if (comparator === "above" ? ratio > neededRatio : ratio < neededRatio)
      hits += 1;
  }
  if (samples < minSamples) return null;
  return {
    rate: hits / samples,
    samples,
    horizonDays,
    neededRatio,
    sinceYear: new Date(series[0][0] * 1000).getUTCFullYear(),
  };
}

/** Whole days from `now` to the observation, at least 1; null once passed. */
export function daysLeft(now: number, observation: number): number | null {
  if (observation <= now) return null;
  return Math.max(1, Math.round((observation - now) / DAY));
}

export interface MoveStats {
  horizonDays: number;
  samples: number;
  /** Median size of a move, in percent, ignoring direction. */
  typicalPct: number;
  /** 10th and 90th percentile moves, in percent: 80% of moves fall between. */
  lowPct: number;
  highPct: number;
  /** Share of moves that ended higher, 0 to 1. */
  upShare: number;
}

const percentile = (sorted: number[], q: number) =>
  sorted[
    Math.min(
      sorted.length - 1,
      Math.max(0, Math.round(q * (sorted.length - 1))),
    )
  ];

/** How far the price moved over every past window of `horizonDays` days.
 * Null with fewer than `minSamples` windows. */
export function moveStats(
  series: DailySeries,
  horizonDays: number,
  minSamples = 60,
): MoveStats | null {
  if (!Number.isInteger(horizonDays) || horizonDays < 1) return null;
  const byDay = new Map(series.map(([ts, price]) => [dayOf(ts), price]));
  const moves: number[] = [];
  for (const [ts, start] of series) {
    const end = byDay.get(dayOf(ts) + horizonDays);
    if (end !== undefined) moves.push((end / start - 1) * 100);
  }
  if (moves.length < minSamples) return null;
  const sorted = [...moves].sort((a, b) => a - b);
  const sizes = moves.map(Math.abs).sort((a, b) => a - b);
  return {
    horizonDays,
    samples: moves.length,
    typicalPct: percentile(sizes, 0.5),
    lowPct: percentile(sorted, 0.1),
    highPct: percentile(sorted, 0.9),
    upShare: moves.filter((m) => m > 0).length / moves.length,
  };
}

export interface RecentStats {
  days: number;
  lowUsd: number;
  highUsd: number;
  /** Change from the first day in the period to `currentUsd`, in percent. */
  changePct: number;
}

/** Low, high and change over the last `days` days of the series, ending at
 * the current price. Null without enough data. */
export function recentStats(
  series: DailySeries,
  currentUsd: number,
  days = 30,
): RecentStats | null {
  if (series.length < 2 || !(currentUsd > 0)) return null;
  const last = dayOf(series[series.length - 1][0]);
  const window = series.filter(([ts]) => dayOf(ts) > last - days);
  if (window.length < Math.min(days, 7)) return null;
  const prices = [...window.map(([, p]) => p), currentUsd];
  return {
    days,
    lowUsd: Math.min(...prices),
    highUsd: Math.max(...prices),
    changePct: (currentUsd / window[0][1] - 1) * 100,
  };
}
