/** Browser calls to /api/market-data/*. The CoinGecko key stays on the
 * server; these only pass validated asset identifiers. */
import type { PriceAsset, PriceSource } from "./price-reference";
import type { PriceSeries, SettlementPoint } from "./settlement";

export interface AssetHit {
  asset: PriceAsset;
  image: string | null;
  rank: number | null;
}

export interface QuoteResponse {
  priceUsd: string;
  change24h: number | null;
  series: PriceSeries;
  at: number;
}

export type SettlementResponse =
  | { status: "pending"; availableAt: number }
  | { status: "settled"; point: SettlementPoint }
  | { status: "missing" };

export function sourceQuery(source: PriceSource): string {
  const params = new URLSearchParams(
    source.kind === "coin"
      ? { coin: source.coinId }
      : { token: source.tokenAddress, pool: source.poolAddress },
  );
  return params.toString();
}

async function read<T>(path: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch(path, { signal });
  const body = (await response.json().catch(() => null)) as
    | (T & { error?: string })
    | null;
  if (!response.ok || !body)
    throw new Error(body?.error ?? "Price data is unavailable right now.");
  return body;
}

export const searchAssets = (query: string, signal?: AbortSignal) =>
  read<{ results: AssetHit[] }>(
    `/api/market-data/search?${new URLSearchParams({ q: query })}`,
    signal,
  ).then((body) => body.results);

export const fetchQuote = (source: PriceSource, signal?: AbortSignal) =>
  read<QuoteResponse>(`/api/market-data/quote?${sourceQuery(source)}`, signal);

export const fetchHistory = (source: PriceSource, signal?: AbortSignal) =>
  read<{ series: [number, number][] }>(
    `/api/market-data/history?${sourceQuery(source)}`,
    signal,
  ).then((body) => body.series);

export const fetchSettlement = (
  source: PriceSource,
  at: number,
  signal?: AbortSignal,
) =>
  read<SettlementResponse>(
    `/api/market-data/settlement?${sourceQuery(source)}&at=${at}`,
    signal,
  );
