"use client";
/** A price market's history from CoinGecko's daily prices: the move needed
 * now and how often it happened over periods as long as the time left, how
 * far the price usually moves over such a period, the last 30 days, the price
 * on the same date in past years, and the observation month's range in past
 * years. Display only; settlement never reads it. */
import { useMemo } from "react";
import { useI18n } from "../preferences-provider";
import { formatUsd } from "../../lib/coingecko/decimal";
import {
  baseRate,
  daysLeft,
  monthRangePastYears,
  moveStats,
  recentStats,
  sameDatePastYears,
} from "../../lib/coingecko/history";
import type { PriceReference } from "../../lib/coingecko/price-reference";
import { PriceHistoryTables } from "./price-history-tables";
import { useDailyPriceHistory } from "./use-daily-price-history";

const usd = (value: number, locale: string) => formatUsd(String(value), locale);
const pct = (value: number, digits = 1) =>
  `${value > 0 ? "+" : value < 0 ? "−" : ""}${Math.abs(value).toFixed(digits)}%`;

export function PriceHistory({
  reference,
  currentUsd,
  now,
}: {
  reference: PriceReference;
  /** The live price; null hides the parts that need it. */
  currentUsd: string | null;
  /** Unix seconds. */
  now: number;
}) {
  const { t, locale } = useI18n();
  const { asset, comparator, strikeUsd, observationTimestamp } = reference;
  const series = useDailyPriceHistory(asset);

  const strike = Number(strikeUsd);
  const current = currentUsd ? Number(currentUsd) : null;
  const horizon = daysLeft(now, observationTimestamp);
  const stats = useMemo(() => {
    if (!series) return null;
    return {
      sameDate: sameDatePastYears(series, observationTimestamp),
      month: monthRangePastYears(series, observationTimestamp),
      rate:
        current && horizon !== null
          ? baseRate(series, current, strike, comparator, horizon)
          : null,
      moves: horizon !== null ? moveStats(series, horizon) : null,
      recent: current ? recentStats(series, current) : null,
    };
  }, [series, observationTimestamp, current, horizon, strike, comparator]);

  if (
    !stats ||
    (!stats.rate &&
      !stats.recent &&
      !stats.sameDate.length &&
      !stats.month.length)
  )
    return null;

  const { rate, moves, recent } = stats;
  const days = horizon ?? 0;

  const facts: { label: string; value: string; hint?: string }[] = [];
  if (rate)
    facts.push(
      {
        label: t("Move needed"),
        value: pct((rate.neededRatio - 1) * 100),
        hint:
          comparator === "above"
            ? t("From now, to finish above the strike")
            : t("From now, to finish below the strike"),
      },
      {
        label: t("Happened before"),
        value: `${(rate.rate * 100).toFixed(0)}%`,
        hint: t("of {value0} past {value1}-day periods since {value2}", {
          value0: rate.samples.toLocaleString(locale),
          value1: days,
          value2: rate.sinceYear,
        }),
      },
    );
  if (moves)
    facts.push(
      {
        label: t("Typical {value0}-day move", { value0: days }),
        value: `±${moves.typicalPct.toFixed(1)}%`,
        hint: t("Half of past moves were smaller"),
      },
      {
        label: t("8 in 10 moves"),
        value: `${pct(moves.lowPct)} ${t("to")} ${pct(moves.highPct)}`,
        hint: t("{value0} of periods ended higher", {
          value0: `${(moves.upShare * 100).toFixed(0)}%`,
        }),
      },
    );
  if (recent)
    facts.push(
      {
        label: t("Last 30 days"),
        value: `${usd(recent.lowUsd, locale)} – ${usd(recent.highUsd, locale)}`,
        hint: t("Low – high"),
      },
      {
        label: t("30-day change"),
        value: pct(recent.changePct),
      },
    );

  return (
    <section className="price-history" aria-labelledby="price-history-heading">
      <h3 id="price-history-heading">{t("Price history")}</h3>
      <p className="price-history-note">
        {t("From CoinGecko's daily prices. History, not a forecast.")}
      </p>
      {facts.length > 0 && (
        <dl className="price-history-facts">
          {facts.map((fact) => (
            <div key={fact.label}>
              <dt>{fact.label}</dt>
              <dd>{fact.value}</dd>
              {fact.hint && <dd className="price-history-hint">{fact.hint}</dd>}
            </div>
          ))}
        </dl>
      )}
      <PriceHistoryTables
        timestamp={observationTimestamp}
        sameDate={stats.sameDate}
        month={stats.month}
        threshold={{ strike, comparator }}
      />
    </section>
  );
}
