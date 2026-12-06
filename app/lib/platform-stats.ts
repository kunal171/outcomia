/** Platform stats: types for the indexer's platformStats query and the pure
 * helpers the stats page and its tests share. */

export type MintVolume = {
  mint: string;
  decimals: number | null;
  symbol: string | null;
  /** Quote atoms of this mint; never added across mints. */
  volume: string;
  volume24h: string;
  trades: number;
};

export type DailyActivity = {
  /** Unix seconds at 00:00 UTC. */
  day: number;
  mint: string;
  volume: string;
  trades: number;
  traders: number;
};

export type PlatformStats = {
  users: number;
  newUsers24h: number;
  profiles: number;
  traders: number;
  traders24h: number;
  trades: number;
  trades24h: number;
  predictionMarkets: number;
  spotMarkets: number;
  openMarkets: number;
  resolvedMarkets: number;
  callouts: number;
  calloutsAccepted: number;
  clubs: number;
  firstTradeAt: number | null;
  slot: string | null;
  volume: MintVolume[];
  daily: DailyActivity[];
};

export type DayPoint = {
  day: number;
  /** Whole tokens. */
  volume: number;
  trades: number;
  traders: number;
};

export const DAY_SECONDS = 86_400;
export const CHART_DAYS = 30;

/** Atoms to whole tokens. */
export function tokens(atoms: string, decimals: number | null): number {
  const n = Number(atoms);
  return Number.isFinite(n) ? n / 10 ** Math.max(0, decimals ?? 0) : 0;
}

/** One point per day for one mint, oldest first, ending today (UTC). Days
 * without trades are zero, so the bars keep an even spacing. */
export function dailySeries(
  daily: DailyActivity[],
  mint: string,
  decimals: number | null,
  days = CHART_DAYS,
  now = Date.now(),
): DayPoint[] {
  const today = Math.floor(now / 1000 / DAY_SECONDS) * DAY_SECONDS;
  const byDay = new Map(
    daily.filter((d) => d.mint === mint).map((d) => [d.day, d]),
  );
  return Array.from({ length: days }, (_, i) => {
    const day = today - (days - 1 - i) * DAY_SECONDS;
    const row = byDay.get(day);
    return {
      day,
      volume: row ? tokens(row.volume, decimals) : 0,
      trades: row?.trades ?? 0,
      traders: row?.traders ?? 0,
    };
  });
}

/** A round ceiling for a chart axis: 1, 2 or 5 times a power of ten. */
export function niceCeiling(value: number): number {
  if (!(value > 0)) return 1;
  const power = 10 ** Math.floor(Math.log10(value));
  for (const step of [1, 2, 5, 10])
    if (value <= step * power) return step * power;
  return 10 * power;
}

/** Share of a whole, 0–100, rounded; 0 when the whole is 0. */
export function percent(part: number, whole: number): number {
  return whole > 0 ? Math.round((part / whole) * 100) : 0;
}
