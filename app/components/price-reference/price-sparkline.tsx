"use client";
import type { Comparator } from "../../lib/coingecko/price-reference";
import type { PriceSeries } from "../../lib/coingecko/settlement";

interface PriceSparklineProps {
  series: PriceSeries;
  /** Draws the strike as a dashed line and tints the side that pays YES. */
  strikeUsd?: string;
  comparator?: Comparator;
  /** Marks the observation time when it falls inside the series. */
  observationTimestamp?: number;
  label: string;
}

const W = 320;
const H = 96;
const PAD = 6;

/** Seven days of hourly prices. Prices span many orders of magnitude, so the
 * scale is taken from the data (and the strike, so it is always in view). */
export function PriceSparkline({
  series,
  strikeUsd,
  comparator,
  observationTimestamp,
  label,
}: PriceSparklineProps) {
  if (series.length < 2) return null;
  const prices = series.map(([, p]) => Number(p));
  const strike = strikeUsd ? Number(strikeUsd) : null;
  const values = strike !== null ? [...prices, strike] : prices;
  let lo = Math.min(...values);
  let hi = Math.max(...values);
  if (hi === lo) {
    hi += Math.abs(hi) * 0.01 || 1;
    lo -= Math.abs(lo) * 0.01 || 1;
  }
  const t0 = series[0][0];
  const t1 = series[series.length - 1][0];
  const x = (t: number) => PAD + ((t - t0) / (t1 - t0 || 1)) * (W - PAD * 2);
  const y = (p: number) => PAD + (1 - (p - lo) / (hi - lo)) * (H - PAD * 2);
  const path = series
    .map(([t], i) => `${i ? "L" : "M"}${x(t).toFixed(1)},${y(prices[i]).toFixed(1)}`)
    .join("");
  const last = series[series.length - 1];
  const strikeY = strike !== null ? y(strike) : null;
  const observedX =
    observationTimestamp !== undefined &&
    observationTimestamp >= t0 &&
    observationTimestamp <= t1
      ? x(observationTimestamp)
      : null;
  return (
    <svg
      className="price-sparkline"
      viewBox={`0 0 ${W} ${H}`}
      role="img"
      aria-label={label}
    >
      {strikeY !== null && comparator && (
        <rect
          className="price-sparkline-yes-zone"
          x={0}
          width={W}
          y={comparator === "above" ? 0 : strikeY}
          height={comparator === "above" ? strikeY : H - strikeY}
        />
      )}
      {strikeY !== null && (
        <line
          className="price-sparkline-strike"
          x1={0}
          x2={W}
          y1={strikeY}
          y2={strikeY}
          vectorEffect="non-scaling-stroke"
        />
      )}
      {observedX !== null && (
        <line
          className="price-sparkline-observed"
          x1={observedX}
          x2={observedX}
          y1={0}
          y2={H}
          vectorEffect="non-scaling-stroke"
        />
      )}
      <path
        className="price-sparkline-line"
        d={path}
        vectorEffect="non-scaling-stroke"
      />
      <circle
        className="price-sparkline-dot"
        cx={x(last[0])}
        cy={y(Number(last[1]))}
        r={3}
      />
    </svg>
  );
}
