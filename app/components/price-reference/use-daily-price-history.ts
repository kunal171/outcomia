"use client";

import { useEffect, useState } from "react";
import { fetchHistory } from "../../lib/coingecko/client";
import type { DailySeries } from "../../lib/coingecko/history";
import type { PriceSource } from "../../lib/coingecko/price-reference";

/** An empty result means the data request failed. Null means it is loading. */
export function useDailyPriceHistory(asset: PriceSource): DailySeries | null {
  const [result, setResult] = useState<{ asset: PriceSource; series: DailySeries } | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    fetchHistory(asset, controller.signal).then(
      (series) => {
        if (!controller.signal.aborted) setResult({ asset, series });
      },
      () => {
        if (!controller.signal.aborted) setResult({ asset, series: [] });
      },
    );
    return () => controller.abort();
  }, [asset]);

  return result?.asset === asset ? result.series : null;
}
