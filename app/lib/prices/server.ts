/** Convert the configured collateral assets using CoinGecko first and Pyth for gaps. */
import type { CoinGeckoClient } from "../coingecko/server";
import { pythPrices } from "./pyth-server";
import { priceSources } from "./sources";
import { isFreshQuote, type Price } from "./usd";

export async function usdPrices(
  env: NodeJS.ProcessEnv,
  coinGecko: Pick<CoinGeckoClient, "spotUsd">,
  transport: typeof fetch = fetch,
  nowSeconds = Math.floor(Date.now() / 1000),
): Promise<{ prices: Record<string, Price>; unavailable: string[] }> {
  const sources = priceSources(env.PRICE_SOURCES);
  const entries = Object.entries(sources);
  const prices: Record<string, Price> = {};
  const coinIds = entries.flatMap(([, source]) =>
    !("fixed" in source) && source.coingecko ? [source.coingecko] : [],
  );
  const quotes: Awaited<ReturnType<CoinGeckoClient["spotUsd"]>> =
    await coinGecko.spotUsd(coinIds).catch(() => ({}));
  const fallback = new Map<string, string>();
  for (const [asset, source] of entries) {
    if ("fixed" in source) {
      prices[asset] = { usd: source.fixed, source: "fixed" };
      continue;
    }
    const quote = source.coingecko ? quotes[source.coingecko] : undefined;
    if (quote && isFreshQuote(quote.publishTime, nowSeconds)) {
      prices[asset] = { ...quote, source: "coingecko" };
    } else if (source.pyth) {
      fallback.set(asset, source.pyth);
    }
  }
  if (fallback.size) {
    const latest = await pythPrices([...new Set(fallback.values())], env, transport, nowSeconds);
    for (const [asset, feed] of fallback) {
      if (latest[feed]) prices[asset] = latest[feed];
    }
  }
  return { prices, unavailable: Object.keys(sources).filter((asset) => !prices[asset]) };
}
