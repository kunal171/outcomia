"use client";
/** A price market's live CoinGecko price, for market lists. Shows nothing
 * for other markets: only names in the price-market format load their rules,
 * and the price shows only when those rules match the on-chain hash. */
import { useEffect, useState } from "react";
import { useI18n } from "../preferences-provider";
import { loadRulesDocument } from "../../lib/rules-document";
import {
  looksLikePriceMarketName,
  priceReferenceFromRules,
  type PriceReference,
} from "../../lib/coingecko/price-reference";
import { formatUsd, percentFrom } from "../../lib/coingecko/decimal";
import { fetchQuote } from "../../lib/coingecko/client";

const REFRESH_MS = 60_000;
export const COINGECKO_API_URL = "https://www.coingecko.com/en/api";

export function PriceTicker({
  name,
  rulesUri,
  rulesHash,
}: {
  name: string | null | undefined;
  rulesUri: string;
  rulesHash: ArrayLike<number>;
}) {
  const candidate = looksLikePriceMarketName(name);
  const hashKey = Array.from(rulesHash).join(",");
  const [reference, setReference] = useState<PriceReference | null>(null);
  useEffect(() => {
    if (!candidate) return;
    let live = true;
    loadRulesDocument(rulesUri, rulesHash)
      .then(({ doc, verified }) => {
        if (live && verified) setReference(priceReferenceFromRules(doc));
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
    // The hash contents identify the rules; the array itself is re-created.
  }, [candidate, rulesUri, hashKey]);
  return reference ? <TickerView reference={reference} /> : null;
}

function TickerView({ reference }: { reference: PriceReference }) {
  const { t, locale } = useI18n();
  const { asset, strikeUsd } = reference;
  const [price, setPrice] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    const load = () => {
      if (document.visibilityState !== "visible") return;
      fetchQuote(asset, controller.signal)
        .then((quote) => setPrice(quote.priceUsd))
        .catch(() => undefined);
    };
    load();
    const timer = setInterval(load, REFRESH_MS);
    return () => {
      controller.abort();
      clearInterval(timer);
    };
  }, [asset]);

  const distance = price ? percentFrom(strikeUsd, price) : null;
  return (
    <div className="price-ticker">
      <span className="price-ticker-label">
        {t("{value0} now", { value0: asset.symbol.toUpperCase() })}
      </span>
      <strong className="price-ticker-price">
        {price ? formatUsd(price, locale) : "—"}
      </strong>
      {distance !== null && (
        <span
          className={distance >= 0 ? "price-change-up" : "price-change-down"}
        >
          {t("{value0} from the {value1} strike", {
            value0: `${distance > 0 ? "+" : ""}${distance.toFixed(2)}%`,
            value1: formatUsd(strikeUsd, locale),
          })}
        </span>
      )}
      <PoweredByCoinGecko />
    </div>
  );
}

export function PoweredByCoinGecko() {
  const { t } = useI18n();
  return (
    <a
      className="price-powered-by"
      href={COINGECKO_API_URL}
      target="_blank"
      rel="noopener noreferrer"
    >
      {t("Powered by CoinGecko API")}
    </a>
  );
}
