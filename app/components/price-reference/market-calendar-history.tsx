"use client";

import { useMemo, useState } from "react";
import { monthRangePastYears, sameDatePastYears } from "../../lib/coingecko/history";
import type { PriceAsset } from "../../lib/coingecko/price-reference";
import { useI18n } from "../preferences-provider";
import { PriceHistoryTables } from "./price-history-tables";
import { useDailyPriceHistory } from "./use-daily-price-history";

type Props = {
  asset: PriceAsset;
  timestamp: number;
  fromTradingClose: boolean;
};

/** Keeps multi-asset pages compact and loads history when its section opens. */
export function MarketCalendarHistory({ openByDefault, ...props }: Props & { openByDefault: boolean }) {
  const { t } = useI18n();
  const [opened, setOpened] = useState(openByDefault);
  return (
    <details
      className="price-history market-calendar-history"
      open={openByDefault}
      onToggle={(event) => {
        if (event.currentTarget.open) setOpened(true);
      }}
    >
      <summary>{t("Price history")}</summary>
      {opened && <CalendarHistory {...props} />}
    </details>
  );
}

function CalendarHistory({ asset, timestamp, fromTradingClose }: Props) {
  const { t } = useI18n();
  const series = useDailyPriceHistory(asset);
  const rows = useMemo(() => series && {
    sameDate: sameDatePastYears(series, timestamp),
    month: monthRangePastYears(series, timestamp),
  }, [series, timestamp]);

  if (!rows) return <p className="price-history-note" role="status">{t("Loading price history…")}</p>;
  if (!rows.sameDate.length && !rows.month.length) {
    return <p className="price-history-note" role="status">{t("Price history is unavailable for this date.")}</p>;
  }
  return (
    <>
      {fromTradingClose && (
        <p className="price-history-note">{t("Past years are compared using the trading close date in UTC.")}</p>
      )}
      <PriceHistoryTables timestamp={timestamp} {...rows} />
    </>
  );
}
