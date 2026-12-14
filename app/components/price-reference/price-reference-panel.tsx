"use client";
import { useEffect, useState } from "react";
import { useI18n } from "../preferences-provider";
import { PriceSparkline } from "./price-sparkline";
import { PoweredByCoinGecko } from "./price-ticker";
import { MarketPriceContext } from "./market-price-context";
import { PriceHistory } from "./price-history";
import { loadRulesDocument } from "../../lib/rules-document";
import {
  marketPriceAnalysis,
  type MarketPriceAnalysis,
} from "../../lib/coingecko/market-price-analysis";
import {
  outcomeFor,
  referencePageUrl,
  settlementDue,
  settlementRequest,
  SETTLEMENT_DELAY_SECONDS,
  type PriceReference,
} from "../../lib/coingecko/price-reference";
import {
  formatUsd,
  percentFrom,
} from "../../lib/coingecko/decimal";
import {
  fetchQuote,
  fetchSettlement,
  type QuoteResponse,
  type SettlementResponse,
} from "../../lib/coingecko/client";

const QUOTE_REFRESH_MS = 60_000;
const SETTLEMENT_RETRY_MS = 60_000;

interface PriceReferencePanelProps {
  rulesUri: string;
  rulesHash: ArrayLike<number>;
  closeTimestamp: number;
  marketKind?: "binary" | "multi";
}

const nowSeconds = () => Math.floor(Date.now() / 1000);

/** Loads the verified rules shared by the price and settlement views. */
export function PriceReferencePanel({
  rulesUri,
  rulesHash,
  closeTimestamp,
  marketKind = "binary",
}: PriceReferencePanelProps) {
  const rulesKey = `${marketKind}:${rulesUri}#${Array.from(rulesHash).join(",")}`;
  const [loaded, setLoaded] = useState<{
    rulesKey: string;
    analysis: MarketPriceAnalysis | null;
  } | null>(null);

  useEffect(() => {
    let live = true;
    loadRulesDocument(rulesUri, rulesHash)
      .then((rules) => {
        if (live) setLoaded({ rulesKey, analysis: marketPriceAnalysis(rules, marketKind) });
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
    // The hash contents identify the rules; RPC reads can create a new array.
  }, [rulesKey]);

  if (loaded?.rulesKey !== rulesKey || !loaded.analysis) return null;
  return loaded.analysis.kind === "settlement"
    ? <PriceReferenceView key={rulesKey} reference={loaded.analysis.reference} />
    : <MarketPriceContext
        key={rulesKey}
        assets={loaded.analysis.assets}
        historyTimestamp={loaded.analysis.observationTimestamp ?? closeTimestamp}
        fromTradingClose={loaded.analysis.observationTimestamp === undefined}
      />;
}

export function PriceReferenceView({ reference }: { reference: PriceReference }) {
  const { t, locale } = useI18n();
  const { asset, comparator, strikeUsd, observationTimestamp } = reference;
  const [now, setNow] = useState(nowSeconds);
  const [quote, setQuote] = useState<QuoteResponse | null>(null);
  const [quoteError, setQuoteError] = useState<string | null>(null);
  const [settlement, setSettlement] = useState<SettlementResponse | null>(null);
  const due = settlementDue(reference, now);
  const observed = now >= observationTimestamp;

  useEffect(() => {
    const timer = setInterval(() => setNow(nowSeconds()), 30_000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const load = () => {
      if (document.visibilityState !== "visible") return;
      fetchQuote(asset, controller.signal)
        .then((next) => {
          setQuote(next);
          setQuoteError(null);
        })
        .catch((cause: unknown) => {
          if ((cause as { name?: string })?.name === "AbortError") return;
          setQuoteError(
            cause instanceof Error ? cause.message : String(cause),
          );
        });
    };
    load();
    const timer = observed ? null : setInterval(load, QUOTE_REFRESH_MS);
    return () => {
      controller.abort();
      if (timer) clearInterval(timer);
    };
  }, [asset, observed]);

  // Read the settlement point once it is due, and keep retrying (rate
  // limits, or a gap CoinGecko may still fill) until a point is found.
  useEffect(() => {
    if (!due) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | null = null;
    const load = () => {
      fetchSettlement(asset, observationTimestamp, controller.signal)
        .then((next) => {
          setSettlement(next);
          if (next.status !== "settled")
            timer = setTimeout(load, SETTLEMENT_RETRY_MS);
        })
        .catch((cause: unknown) => {
          if ((cause as { name?: string })?.name === "AbortError") return;
          timer = setTimeout(load, SETTLEMENT_RETRY_MS);
        });
    };
    load();
    return () => {
      controller.abort();
      if (timer) clearTimeout(timer);
    };
  }, [asset, observationTimestamp, due]);

  const when = new Date(observationTimestamp * 1000).toLocaleString(locale, {
    timeZone: "UTC",
    dateStyle: "medium",
    timeStyle: "short",
  });
  const settledPoint =
    settlement?.status === "settled" ? settlement.point : null;
  const shown = settledPoint?.priceUsd ?? quote?.priceUsd ?? null;
  const distance = shown ? percentFrom(strikeUsd, shown) : null;
  // After the observation time only the settlement point may suggest an
  // outcome; today's price says nothing about it.
  const reading: "YES" | "NO" | "Invalid" | null = settledPoint
    ? outcomeFor(reference, settledPoint.priceUsd)
    : settlement?.status === "missing"
      ? "Invalid"
      : !observed && quote
        ? outcomeFor(reference, quote.priceUsd)
        : null;
  const symbol = asset.symbol.toUpperCase();
  const side = comparator === "above" ? t("above") : t("below");
  const sign = (n: number) => `${n > 0 ? "+" : ""}${n.toFixed(2)}%`;

  return (
    <section
      className="price-reference"
      aria-labelledby="price-reference-heading"
    >
      <header className="price-reference-head">
        <div>
          <p className="price-reference-eyebrow">{t("Price market")}</p>
          <h2 id="price-reference-heading">
            {t("{asset} {side} {strike}", {
              asset: symbol,
              side,
              strike: formatUsd(strikeUsd, locale),
            })}
          </h2>
          <p className="price-reference-when">
            {t("Settles on the price at {time} UTC", { time: when })}
          </p>
        </div>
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
      </header>

      <div className="price-reference-body">
        <dl className="price-reference-facts">
          <div>
            <dt>{settledPoint ? t("Settlement price") : t("Price now")}</dt>
            <dd className="price-reference-price">
              {shown ? formatUsd(shown, locale) : "—"}
            </dd>
          </div>
          {!settledPoint && quote?.change24h != null && (
            <div>
              <dt>{t("24h change")}</dt>
              <dd
                className={
                  quote.change24h >= 0 ? "price-change-up" : "price-change-down"
                }
              >
                {sign(quote.change24h)}
              </dd>
            </div>
          )}
          <div>
            <dt>{t("From strike")}</dt>
            <dd>{distance === null ? "—" : sign(distance)}</dd>
          </div>
          <div>
            <dt>{observed ? t("Rules point to") : t("If it settled now")}</dt>
            <dd>
              {reading ? (
                <span
                  className={`price-reading price-reading-${reading.toLowerCase()}`}
                >
                  {t(reading)}
                </span>
              ) : (
                "—"
              )}
            </dd>
          </div>
        </dl>
        {quote && (
          <PriceSparkline
            series={quote.series}
            strikeUsd={strikeUsd}
            comparator={comparator}
            observationTimestamp={observationTimestamp}
            label={t("{asset} price over the last 7 days, with the strike", {
              asset: symbol,
            })}
          />
        )}
      </div>

      <p className="price-reference-status" role="status">
        {settledPoint
          ? t(
              "The resolver still proposes the outcome, and anyone can check it against CoinGecko during the review period.",
            )
          : settlement?.status === "missing"
            ? t(
                "CoinGecko has no price for the observation time, so the rules point to Invalid.",
              )
            : observed
              ? t("The settlement price is final {minutes} minutes after the observation time.", {
                  minutes: SETTLEMENT_DELAY_SECONDS / 60,
                })
              : quoteError
                ? t("Live price unavailable right now. The market itself is unaffected.")
                : t("Live reading, not the result. The price at the observation time decides.")}
      </p>

      <PriceHistory
        reference={reference}
        currentUsd={quote?.priceUsd ?? null}
        now={now}
      />

      <details className="price-reference-method">
        <summary>{t("How this market settles")}</summary>
        <p>
          {asset.kind === "coin"
            ? t(
                "The CoinGecko USD price of {asset} at the observation hour. If that point is missing, the latest one in the hour before. A tie with the strike resolves NO.",
                { asset: symbol },
              )
            : t(
                "The close of the hourly candle ending at the observation time, in the Solana pool named in the rules. A quiet pool carries its last close forward for up to 24 hours. A tie with the strike resolves NO.",
              )}
        </p>
        <code className="price-reference-request">
          {settlementRequest(reference)}
        </code>
      </details>
      <p className="price-reference-powered">
        <PoweredByCoinGecko />
      </p>
    </section>
  );
}
