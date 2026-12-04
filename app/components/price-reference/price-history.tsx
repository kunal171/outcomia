"use client";
/** A price market's history from CoinGecko's daily prices: how often the
 * needed move happened over periods as long as the time left, the price on
 * the same date in past years, and the observation month's range in past
 * years. Display only; settlement never reads it. */
import { useEffect, useMemo, useState } from "react";
import { useI18n } from "../preferences-provider";
import { fetchHistory } from "../../lib/coingecko/client";
import { formatUsd } from "../../lib/coingecko/decimal";
import {
  baseRate,
  daysLeft,
  monthRangePastYears,
  sameDatePastYears,
  type DailySeries,
} from "../../lib/coingecko/history";
import type { PriceReference } from "../../lib/coingecko/price-reference";

const usd = (value: number, locale: string) => formatUsd(String(value), locale);

export function PriceHistory({
  reference,
  currentUsd,
  now,
}: {
  reference: PriceReference;
  /** The live price, for the base rate; null hides it. */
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
  const horizon = daysLeft(now, observationTimestamp);
  const stats = useMemo(() => {
    if (!series) return null;
    return {
      sameDate: sameDatePastYears(series, observationTimestamp),
      month: monthRangePastYears(series, observationTimestamp),
      rate:
        currentUsd && horizon !== null
          ? baseRate(series, Number(currentUsd), strike, comparator, horizon)
          : null,
    };
  }, [series, observationTimestamp, currentUsd, horizon, strike, comparator]);

  if (!stats || (!stats.rate && !stats.sameDate.length && !stats.month.length))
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
  const symbol = asset.symbol.toUpperCase();
  const rate = stats.rate;
  const sentence = rate
    ? (() => {
        const values = {
          days: rate.horizonDays,
          year: rate.sinceYear,
          asset: symbol,
          move: `${Math.abs((rate.neededRatio - 1) * 100).toFixed(1)}%`,
        };
        if (comparator === "above")
          return rate.neededRatio > 1
            ? t(
                "of past {days}-day periods since {year}, {asset} rose more than {move}. That is the rise it needs now to finish above the strike.",
                values,
              )
            : t(
                "of past {days}-day periods since {year}, {asset} fell less than {move} or rose. It can fall at most that much now and still finish above the strike.",
                values,
              );
        return rate.neededRatio < 1
          ? t(
              "of past {days}-day periods since {year}, {asset} fell more than {move}. That is the fall it needs now to finish below the strike.",
              values,
            )
          : t(
              "of past {days}-day periods since {year}, {asset} rose less than {move} or fell. It can rise at most that much now and still finish below the strike.",
              values,
            );
      })()
    : null;

  return (
    <section className="price-history" aria-labelledby="price-history-heading">
      <h3 id="price-history-heading">{t("Price history")}</h3>
      <p className="price-history-note">
        {t("From CoinGecko's daily prices. History, not a forecast.")}
      </p>
      {rate && sentence && (
        <p className="price-history-rate">
          <strong>{`${(rate.rate * 100).toFixed(0)}%`}</strong> {sentence}
        </p>
      )}
      <div className="price-history-tables">
        {stats.sameDate.length > 0 && (
          <table className="price-history-table">
            <caption>
              {t("{value0} in past years", { value0: dayLabel })}
            </caption>
            <tbody>
              {stats.sameDate.map((row) => {
                const past =
                  comparator === "above"
                    ? row.priceUsd > strike
                    : row.priceUsd < strike;
                return (
                  <tr key={row.year}>
                    <th scope="row">{row.year}</th>
                    <td>{usd(row.priceUsd, locale)}</td>
                    <td
                      className={
                        past ? "price-change-up" : "price-history-muted"
                      }
                    >
                      {past ? t("Past the strike") : t("Short of the strike")}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        {stats.month.length > 0 && (
          <table className="price-history-table">
            <caption>
              {t("{value0} in past years: low – high", { value0: monthLabel })}
            </caption>
            <tbody>
              {stats.month.map((row) => (
                <tr key={row.year}>
                  <th scope="row">{row.year}</th>
                  <td>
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
