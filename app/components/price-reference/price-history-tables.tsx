"use client";

import { formatUsd } from "../../lib/coingecko/decimal";
import type { YearPrice, YearRange } from "../../lib/coingecko/history";
import type { Comparator } from "../../lib/coingecko/price-reference";
import { useI18n } from "../preferences-provider";

/** Shared calendar comparison for verified price references and market context. */
export function PriceHistoryTables({
  timestamp,
  sameDate,
  month,
  threshold,
}: {
  timestamp: number;
  sameDate: YearPrice[];
  month: YearRange[];
  threshold?: { strike: number; comparator: Comparator };
}) {
  const { t, locale } = useI18n();
  const date = new Date(timestamp * 1000);
  const dayLabel = date.toLocaleDateString(locale, {
    timeZone: "UTC",
    day: "numeric",
    month: "short",
  });
  const monthLabel = date.toLocaleDateString(locale, {
    timeZone: "UTC",
    month: "long",
  });
  const past = (price: number) =>
    threshold?.comparator === "above"
      ? price > threshold.strike
      : threshold?.comparator === "below" && price < threshold.strike;
  const usd = (price: number) => formatUsd(String(price), locale);

  return (
    <div className="price-history-tables">
      {sameDate.length > 0 && (
        <table className="price-history-table">
          <caption>
            {t("{value0} in past years", { value0: dayLabel })}
            <span>
              {threshold
                ? t("Past the strike in {value0} of {value1}", {
                    value0: sameDate.filter(({ priceUsd }) => past(priceUsd)).length,
                    value1: sameDate.length,
                  })
                : t("Price")}
            </span>
          </caption>
          <tbody>
            {sameDate.map(({ year, priceUsd }) => (
              <tr key={year}>
                <th scope="row">{year}</th>
                <td className="price-history-num">{usd(priceUsd)}</td>
                {threshold && (
                  <td className={past(priceUsd) ? "price-history-tag price-change-up" : "price-history-tag"}>
                    {past(priceUsd) ? t("Past the strike") : t("Short of the strike")}
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {month.length > 0 && (
        <table className="price-history-table">
          <caption>
            {t("{value0} in past years", { value0: monthLabel })}
            <span>{t("Low – high")}</span>
          </caption>
          <tbody>
            {month.map(({ year, lowUsd, highUsd }) => (
              <tr key={year}>
                <th scope="row">{year}</th>
                <td className="price-history-num">{usd(lowUsd)} – {usd(highUsd)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
