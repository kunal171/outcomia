"use client";

import { useEffect, useState, type ReactNode } from "react";
import { fetchQuote, type QuoteResponse } from "../../lib/coingecko/client";
import { compareDecimal, formatUsd } from "../../lib/coingecko/decimal";
import { referencePageUrl, type PriceAsset } from "../../lib/coingecko/price-reference";
import { useI18n } from "../preferences-provider";
import { MarketCalendarHistory } from "./market-calendar-history";
import { PriceSparkline } from "./price-sparkline";
import { PoweredByCoinGecko } from "./price-ticker";

const REFRESH_MS = 60_000;

/** CoinGecko charts for contracts that settle under their own published rules. */
export function MarketPriceContext({
  assets,
  historyTimestamp,
  fromTradingClose,
}: {
  assets: PriceAsset[];
  historyTimestamp: number;
  fromTradingClose: boolean;
}) {
  const { t } = useI18n();
  return (
    <section className="price-reference" aria-labelledby="market-price-context-heading">
      <header className="price-reference-head">
        <div>
          <h2 id="market-price-context-heading">{t("Price analysis")}</h2>
          <p className="price-reference-when">
            {t("Resolution follows the published market rules.")}
          </p>
        </div>
      </header>
      {assets.map((asset) => (
        <AssetPrice key={asset.kind === "coin" ? asset.coinId : asset.poolAddress} asset={asset}>
          <MarketCalendarHistory
            asset={asset}
            timestamp={historyTimestamp}
            fromTradingClose={fromTradingClose}
            openByDefault={assets.length === 1}
          />
        </AssetPrice>
      ))}
      <p className="price-reference-powered"><PoweredByCoinGecko /></p>
    </section>
  );
}

function AssetPrice({ asset, children }: { asset: PriceAsset; children: ReactNode }) {
  const { t, locale } = useI18n();
  const [quote, setQuote] = useState<QuoteResponse | null>(null);
  const [unavailable, setUnavailable] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    let loading = false;
    const load = async () => {
      if (loading || document.visibilityState !== "visible") return;
      loading = true;
      try {
        const next = await fetchQuote(asset, controller.signal);
        if (!controller.signal.aborted) {
          setQuote(next);
          setUnavailable(false);
        }
      } catch {
        if (!controller.signal.aborted) {
          setQuote(null);
          setUnavailable(true);
        }
      } finally {
        loading = false;
      }
    };
    void load();
    const timer = setInterval(load, REFRESH_MS);
    document.addEventListener("visibilitychange", load);
    return () => {
      controller.abort();
      clearInterval(timer);
      document.removeEventListener("visibilitychange", load);
    };
  }, [asset]);

  const change = quote?.change24h;
  let low = quote?.series[0]?.[1];
  let high = low;
  for (const [, price] of quote?.series ?? []) {
    if (low === undefined || compareDecimal(price, low) < 0) low = price;
    if (high === undefined || compareDecimal(price, high) > 0) high = price;
  }

  return (
    <div className="market-price-context-asset">
      <div className="market-price-context-asset-heading">
        <h3>{asset.name} ({asset.symbol})</h3>
        <a
          className="price-reference-attribution"
          href={referencePageUrl(asset)}
          target="_blank"
          rel="noopener noreferrer"
        >
          {asset.kind === "coin"
            ? t("Price data provided by CoinGecko")
            : t("On-chain data provided by GeckoTerminal")}
        </a>
      </div>
      {quote && (
        <div className="price-reference-body">
          <dl className="price-reference-facts">
            <div>
              <dt>{t("Price now")}</dt>
              <dd className="price-reference-price">{formatUsd(quote.priceUsd, locale)}</dd>
            </div>
            {change != null && (
              <div>
                <dt>{t("24h change")}</dt>
                <dd className={change >= 0 ? "price-change-up" : "price-change-down"}>
                  {change > 0 ? "+" : ""}{change.toFixed(2)}%
                </dd>
              </div>
            )}
            {low !== undefined && high !== undefined && (
              <div className="market-price-context-range">
                <dt>{t("7-day price range")}</dt>
                <dd>{formatUsd(low, locale)} – {formatUsd(high, locale)}</dd>
              </div>
            )}
          </dl>
          <PriceSparkline
            series={quote.series}
            label={t("{asset} price over the last 7 days", { asset: asset.symbol })}
          />
        </div>
      )}
      {unavailable && <p className="price-reference-status" role="status">{t("Price data is unavailable right now.")}</p>}
      {children}
    </div>
  );
}
