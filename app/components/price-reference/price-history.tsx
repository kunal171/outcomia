"use client";
/** A price market's history from CoinGecko's daily prices: the move needed
 * now and how often it happened over periods as long as the time left, how
 * far the price usually moves over such a period, the last 30 days, the price
 * on the same date in past years, and the observation month's range in past
 * years. Display only; settlement never reads it. */
import { useEffect, useMemo, useState } from "react";
import { useI18n } from "../preferences-provider";
import { fetchHistory } from "../../lib/coingecko/client";
import { formatUsd } from "../../lib/coingecko/decimal";
import {
  baseRate,
  daysLeft,
  monthRangePastYears,
  moveStats,
  recentStats,
  sameDatePastYears,
  type DailySeries,
} from "../../lib/coingecko/history";
import type { PriceReference } from "../../lib/coingecko/price-reference";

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
  const [series, setSeries] = useState<DailySeries | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    fetchHistory(asset, controller.signal)
      .then(setSeries)
      .catch(() => undefined);
    return () => controller.abort();
  }, [asset]);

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

  const target = new Date(observationTimestamp * 1000);
  const dayLabel = target.toLocaleDateString(locale, {
    timeZone: "UTC",
    day: "numeric",
    month: "short",
  });
  const monthLabel = target.toLocaleDateString(locale, {
    timeZone: "UTC",
    month: "long",
  });
  const { rate, moves, recent } = stats;
  const past = (price: number) =>
    comparator === "above" ? price > strike : price < strike;
  const hits = stats.sameDate.filter((row) => past(row.priceUsd)).length;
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
      <div className="price-history-tables">
        {stats.sameDate.length > 0 && (
          <table className="price-history-table">
            <caption>
              {t("{value0} in past years", { value0: dayLabel })}
              <span>
                {t("Past the strike in {value0} of {value1}", {
                  value0: hits,
                  value1: stats.sameDate.length,
                })}
              </span>
            </caption>
            <tbody>
              {stats.sameDate.map((row) => (
                <tr key={row.year}>
                  <th scope="row">{row.year}</th>
                  <td className="price-history-num">
                    {usd(row.priceUsd, locale)}
                  </td>
                  <td
                    className={
                      past(row.priceUsd)
                        ? "price-history-tag price-change-up"
                        : "price-history-tag"
                    }
                  >
                    {past(row.priceUsd)
                      ? t("Past the strike")
                      : t("Short of the strike")}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {stats.month.length > 0 && (
          <table className="price-history-table">
            <caption>
              {t("{value0} in past years", { value0: monthLabel })}
              <span>{t("Low – high")}</span>
            </caption>
            <tbody>
              {stats.month.map((row) => (
                <tr key={row.year}>
                  <th scope="row">{row.year}</th>
                  <td className="price-history-num">
                    {usd(row.lowUsd, locale)} – {usd(row.highUsd, locale)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </section>
  );
}
