"use client";
import { useEffect, useMemo, useState } from "react";
import { useI18n } from "../preferences-provider";
import { PriceSparkline } from "./price-sparkline";
import {
  fetchQuote,
  searchAssets,
  type AssetHit,
  type QuoteResponse,
} from "../../lib/coingecko/client";
import {
  buildPriceReference,
  defaultObservationDate,
  defaultStrike,
  observationFrom,
} from "../../lib/coingecko/builder";
import { formatUsd, strikeFromPrice } from "../../lib/coingecko/decimal";
import {
  priceMarketName,
  type Comparator,
  type PriceReference,
} from "../../lib/coingecko/price-reference";

const SEARCH_DELAY_MS = 350;
const HOURS = Array.from({ length: 24 }, (_, hour) => hour);

interface PriceMarketBuilderProps {
  disabled: boolean;
  onApply: (reference: PriceReference) => void;
}

/** Starts a market from a price: pick any CoinGecko coin or a Solana token
 * mint, a strike and a UTC hour, and the rules, times and settlement
 * reference are written for the creator to review. */
export function PriceMarketBuilder({ disabled, onApply }: PriceMarketBuilderProps) {
  const { t, locale } = useI18n();
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<AssetHit[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [picked, setPicked] = useState<AssetHit | null>(null);
  const [quote, setQuote] = useState<QuoteResponse | null>(null);
  const [quoteError, setQuoteError] = useState<string | null>(null);
  const [comparator, setComparator] = useState<Comparator>("above");
  const [strike, setStrike] = useState("");
  const [date, setDate] = useState(() =>
    defaultObservationDate(Math.floor(Date.now() / 1000)),
  );
  const [hour, setHour] = useState(0);
  const [applied, setApplied] = useState<string | null>(null);

  useEffect(() => {
    const q = query.trim();
    if (q.length < 2 || picked) {
      setHits([]);
      return;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => {
      setSearching(true);
      setSearchError(null);
      searchAssets(q, controller.signal)
        .then(setHits)
        .catch((cause: unknown) => {
          if ((cause as { name?: string })?.name !== "AbortError")
            setSearchError(cause instanceof Error ? cause.message : String(cause));
        })
        .finally(() => setSearching(false));
    }, SEARCH_DELAY_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [query, picked]);

  useEffect(() => {
    if (!picked) return;
    const controller = new AbortController();
    setQuote(null);
    setQuoteError(null);
    fetchQuote(picked.asset, controller.signal)
      .then((next) => {
        setQuote(next);
        setStrike((current) => current || defaultStrike(next.priceUsd));
      })
      .catch((cause: unknown) => {
        if ((cause as { name?: string })?.name !== "AbortError")
          setQuoteError(cause instanceof Error ? cause.message : String(cause));
      });
    return () => controller.abort();
  }, [picked]);

  const built = useMemo(
    () =>
      picked
        ? buildPriceReference(
            picked.asset,
            comparator,
            strike,
            observationFrom(date, hour),
            Math.floor(Date.now() / 1000),
          )
        : null,
    [picked, comparator, strike, date, hour],
  );
  // How far the strike is from the price now: +5% means 5% above it.
  const distance =
    quote && built?.ok
      ? strikeFromPrice(built.reference.strikeUsd, quote.priceUsd)
      : null;

  const pick = (hit: AssetHit) => {
    setPicked(hit);
    setQuery(`${hit.asset.name} (${hit.asset.symbol.toUpperCase()})`);
    setHits([]);
    setStrike("");
    setApplied(null);
  };
  const clear = () => {
    setPicked(null);
    setQuote(null);
    setQuery("");
    setStrike("");
    setApplied(null);
  };

  return (
    <details className="price-builder">
      <summary>
        <span>{t("Start from a price")}</span>
        <small>{t("Any coin or Solana token, settled on CoinGecko data")}</small>
      </summary>
      <div className="price-builder-body">
        <label className="price-builder-search">
          {t("Coin, symbol or Solana token mint")}
          <span className="price-builder-search-row">
            <input
              value={query}
              disabled={disabled}
              onChange={(e) => {
                if (picked) clear();
                setQuery(e.target.value);
              }}
              placeholder={t("e.g. SOL, Jupiter or a mint address")}
              autoComplete="off"
              spellCheck={false}
            />
            {picked && (
              <button type="button" className="text-button" onClick={clear}>
                {t("Change")}
              </button>
            )}
          </span>
        </label>
        {searching && <p className="rules-help">{t("Searching CoinGecko…")}</p>}
        {searchError && (
          <p className="access-denied" role="alert">
            {t(searchError)}
          </p>
        )}
        {!picked && hits.length > 0 && (
          <ul className="price-builder-results" aria-label={t("Search results")}>
            {hits.map((hit) => (
              <li key={hit.asset.kind === "coin" ? hit.asset.coinId : hit.asset.poolAddress}>
                <button type="button" disabled={disabled} onClick={() => pick(hit)}>
                  {hit.image ? (
                    // CoinGecko's own small logo; no Next image optimisation needed.
                    <img src={hit.image} alt="" width={20} height={20} />
                  ) : (
                    <span className="price-builder-logo" aria-hidden="true" />
                  )}
                  <span className="price-builder-name">{hit.asset.name}</span>
                  <span className="price-builder-symbol">
                    {hit.asset.symbol.toUpperCase()}
                  </span>
                  <span className="price-builder-meta">
                    {hit.asset.kind === "solana-token"
                      ? t("Solana pool price")
                      : hit.rank
                        ? `#${hit.rank}`
                        : ""}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
        {!picked && !searching && query.trim().length >= 2 && hits.length === 0 && !searchError && (
          <p className="rules-help">{t("No matches yet. Try a symbol or paste a Solana mint.")}</p>
        )}

        {picked && (
          <div className="price-builder-picked">
            <div className="price-builder-quote">
              <div>
                <span className="price-builder-label">{t("Price now")}</span>
                <strong className="price-builder-price">
                  {quote ? formatUsd(quote.priceUsd, locale) : quoteError ? "—" : "…"}
                </strong>
                {quote?.change24h != null && (
                  <span
                    className={quote.change24h >= 0 ? "price-change-up" : "price-change-down"}
                  >
                    {`${quote.change24h >= 0 ? "+" : ""}${quote.change24h.toFixed(2)}% 24h`}
                  </span>
                )}
                {quoteError && <span className="rules-help">{t(quoteError)}</span>}
              </div>
              {quote && (
                <PriceSparkline
                  series={quote.series}
                  strikeUsd={built?.ok ? built.reference.strikeUsd : undefined}
                  comparator={comparator}
                  label={t("{asset} price over the last 7 days, with the strike", {
                    asset: picked.asset.symbol.toUpperCase(),
                  })}
                />
              )}
            </div>

            <fieldset className="price-builder-side" disabled={disabled}>
              <legend>{t("YES if the price is")}</legend>
              {(["above", "below"] as const).map((side) => (
                <label key={side}>
                  <input
                    type="radio"
                    name="price-builder-side"
                    checked={comparator === side}
                    onChange={() => setComparator(side)}
                  />
                  {side === "above" ? t("Strictly above") : t("Strictly below")}
                </label>
              ))}
            </fieldset>
            <div className="price-builder-row">
              <label>
                {t("Strike (USD)")}
                <input
                  value={strike}
                  disabled={disabled}
                  inputMode="decimal"
                  onChange={(e) => setStrike(e.target.value)}
                />
                {distance !== null && (
                  <small className="rules-help">
                    {t("{percent} from the current price", {
                      percent: `${distance > 0 ? "+" : ""}${distance.toFixed(2)}%`,
                    })}
                  </small>
                )}
              </label>
              <label>
                {t("Observation date (UTC)")}
                <input
                  type="date"
                  value={date}
                  disabled={disabled}
                  onChange={(e) => setDate(e.target.value)}
                />
              </label>
              <label>
                {t("Hour (UTC)")}
                <select
                  value={hour}
                  disabled={disabled}
                  onChange={(e) => setHour(Number(e.target.value))}
                >
                  {HOURS.map((h) => (
                    <option key={h} value={h}>
                      {`${String(h).padStart(2, "0")}:00`}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            {built && !built.ok && (
              <p className="access-denied" role="alert">
                {t(built.error)}
              </p>
            )}
            {built?.ok && (
              <p className="price-builder-preview">
                <span>{t("Market name")}</span>
                <strong>{priceMarketName(built.reference)}</strong>
              </p>
            )}
            <div className="price-builder-actions">
              <button
                type="button"
                className="admin-action-button"
                disabled={disabled || !built?.ok}
                onClick={() => {
                  if (!built?.ok) return;
                  onApply(built.reference);
                  setApplied(priceMarketName(built.reference));
                }}
              >
                {t("Write the rules")}
              </button>
              <a
                className="price-reference-attribution"
                href={
                  picked.asset.kind === "coin"
                    ? "https://www.coingecko.com/en/api"
                    : "https://www.geckoterminal.com"
                }
                target="_blank"
                rel="noopener noreferrer"
              >
                {picked.asset.kind === "coin"
                  ? t("Price data provided by CoinGecko")
                  : t("On-chain data provided by GeckoTerminal")}
              </a>
            </div>
            {applied && (
              <p className="rules-help" role="status">
                {t(
                  "Name, rules, trading close and settlement reference are filled in below. Review them before uploading.",
                )}
              </p>
            )}
          </div>
        )}
      </div>
    </details>
  );
}
