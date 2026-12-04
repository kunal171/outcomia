/** A price market's settlement terms. They sit in the rules document's
 * `additionalRules.priceReference`, so the on-chain rules hash commits to
 * them and every reader can recompute the outcome from CoinGecko's data.
 * No program change: the market still resolves through the normal proposal
 * and review flow; this only makes the evidence exact. */
import { compareDecimal, isDecimal } from "./decimal";

export const PRICE_REFERENCE_KEY = "priceReference";
export const HOUR_SECONDS = 3600;
/** A coin's hourly price can be missing; the rules then use the latest point
 * in the hour before the observation time. */
export const COIN_LOOKBACK_SECONDS = HOUR_SECONDS;
/** A quiet pool can go hours without a swap; the last close stands for up to
 * a day, then the market is Invalid. */
export const POOL_LOOKBACK_SECONDS = 24 * HOUR_SECONDS;
/** Wait this long after the observation time before reading the settlement
 * price, so the hourly point or candle is final. */
export const SETTLEMENT_DELAY_SECONDS = 15 * 60;
/** A public price market's review delay after the proposal. */
export const PRICE_MARKET_REVIEW_SECONDS = 15 * 60;
/** A public price market's own dispute window, set when it is created, so a
 * proposal made 15 minutes after the observation is final 30 minutes later:
 * within an hour of the observation time. */
export const PRICE_MARKET_DISPUTE_WINDOW_SECONDS = 30 * 60;

const COIN_ID = /^[a-z0-9][a-z0-9-]{0,99}$/;
const SOLANA_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const LABEL = /^[^\u0000-\u001f]{1,64}$/;

export type Comparator = "above" | "below";

/** Where a price comes from: a CoinGecko coin, or a Solana token through
 * one fixed pool (for long-tail tokens CoinGecko has no coin page for). */
export type PriceSource =
  | { kind: "coin"; coinId: string }
  | { kind: "solana-token"; tokenAddress: string; poolAddress: string };

export type PriceAsset = PriceSource & { symbol: string; name: string };

export interface PriceReference {
  version: 1;
  provider: "coingecko";
  asset: PriceAsset;
  comparator: Comparator;
  /** USD strike as a decimal string, e.g. "150" or "0.0000025". */
  strikeUsd: string;
  /** Unix seconds, always the top of a UTC hour. */
  observationTimestamp: number;
}

export const isCoinId = (value: unknown): value is string =>
  typeof value === "string" && COIN_ID.test(value);
export const isSolanaAddress = (value: unknown): value is string =>
  typeof value === "string" && SOLANA_ADDRESS.test(value);
const isLabel = (value: unknown): value is string =>
  typeof value === "string" && LABEL.test(value) && value.trim() === value;
export const isTopOfHour = (value: unknown): value is number =>
  typeof value === "number" &&
  Number.isSafeInteger(value) &&
  value > 0 &&
  value % HOUR_SECONDS === 0;

function parseAsset(value: unknown): PriceAsset | null {
  const a = (value ?? {}) as Record<string, unknown>;
  if (!isLabel(a.symbol) || !isLabel(a.name)) return null;
  if (a.kind === "coin" && isCoinId(a.coinId))
    return { kind: "coin", coinId: a.coinId, symbol: a.symbol, name: a.name };
  if (
    a.kind === "solana-token" &&
    isSolanaAddress(a.tokenAddress) &&
    isSolanaAddress(a.poolAddress)
  )
    return {
      kind: "solana-token",
      tokenAddress: a.tokenAddress,
      poolAddress: a.poolAddress,
      symbol: a.symbol,
      name: a.name,
    };
  return null;
}

/** The reference from untrusted JSON, or null when any field is wrong. */
export function parsePriceReference(value: unknown): PriceReference | null {
  const r = (value ?? {}) as Record<string, unknown>;
  if (r.version !== 1 || r.provider !== "coingecko") return null;
  if (r.comparator !== "above" && r.comparator !== "below") return null;
  if (!isDecimal(r.strikeUsd) || compareDecimal(r.strikeUsd, "0") <= 0)
    return null;
  if (!isTopOfHour(r.observationTimestamp)) return null;
  const asset = parseAsset(r.asset);
  if (!asset) return null;
  return {
    version: 1,
    provider: "coingecko",
    asset,
    comparator: r.comparator,
    strikeUsd: r.strikeUsd,
    observationTimestamp: r.observationTimestamp,
  };
}

/** The reference inside a parsed rules document, if it has a valid one. */
export function priceReferenceFromRules(doc: unknown): PriceReference | null {
  const extra = (doc as { additionalRules?: unknown } | null)?.additionalRules;
  if (!extra || typeof extra !== "object") return null;
  return parsePriceReference(
    (extra as Record<string, unknown>)[PRICE_REFERENCE_KEY],
  );
}

/** YES when the settlement price is strictly past the strike; a tie is NO. */
export function outcomeFor(
  reference: Pick<PriceReference, "comparator" | "strikeUsd">,
  priceUsd: string,
): "YES" | "NO" {
  const order = compareDecimal(priceUsd, reference.strikeUsd);
  return (reference.comparator === "above" ? order > 0 : order < 0)
    ? "YES"
    : "NO";
}

export function settlementDue(reference: PriceReference, nowSeconds: number) {
  return nowSeconds >= reference.observationTimestamp + SETTLEMENT_DELAY_SECONDS;
}

/** "31 Dec 2026, 00:00 UTC": fixed English so the hashed rules never depend
 * on the creator's browser locale. */
export function utcLabel(seconds: number): string {
  const d = new Date(seconds * 1000);
  const months = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getUTCDate()} ${months[d.getUTCMonth()]} ${d.getUTCFullYear()}, ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())} UTC`;
}

const word = (c: Comparator) => (c === "above" ? "above" : "below");

/** The short on-chain display name, at most 64 characters. */
export function priceMarketName(reference: PriceReference): string {
  const { asset, comparator, strikeUsd, observationTimestamp } = reference;
  const d = new Date(observationTimestamp * 1000);
  const date = utcLabel(observationTimestamp).split(",")[0];
  const time = `${String(d.getUTCHours()).padStart(2, "0")}:00 UTC`;
  // On-chain names are printable ASCII without outer spaces; some tickers
  // are not ASCII at all.
  const ticker =
    asset.symbol
      .toUpperCase()
      .replace(/[^\x21-\x7e]/g, "")
      .slice(0, 16) || "TOKEN";
  return `${ticker} ${word(comparator)} $${strikeUsd} on ${date} ${time}`
    .slice(0, 64)
    .trim();
}

/** Whether a market name has priceMarketName's shape. Lists use it to skip
 * loading rules for markets that can't be price markets; the rules hash
 * still decides. */
export const looksLikePriceMarketName = (name: string | null | undefined) =>
  !!name && /^\S+ (above|below) \$\d+(\.\d+)? on /.test(name);

/** The public URL a reader can open to check the price by hand. */
export function referencePageUrl(asset: PriceSource): string {
  return asset.kind === "coin"
    ? `https://www.coingecko.com/en/coins/${asset.coinId}`
    : `https://www.geckoterminal.com/solana/pools/${asset.poolAddress}`;
}

/** The exact API request the resolver reads, relative to the API root. */
export function settlementRequest(reference: PriceReference): string {
  const at = reference.observationTimestamp;
  const { asset } = reference;
  if (asset.kind === "coin")
    return `/coins/${asset.coinId}/market_chart/range?vs_currency=usd&from=${at - COIN_LOOKBACK_SECONDS}&to=${at}&precision=full`;
  return `/onchain/networks/solana/pools/${asset.poolAddress}/ohlcv/hour?aggregate=1&before_timestamp=${at}&limit=24&currency=usd&token=${asset.tokenAddress}&include_empty_intervals=true`;
}

export interface PriceRulesText {
  question: string;
  description: string;
  resolutionSource: string;
  yesCriteria: string;
  noCriteria: string;
  invalidCriteria: string;
  evidenceRequirements: string;
  conflictingEvidencePolicy: string;
}

/** Deterministic rules wording for a price market. */
export function priceRulesText(reference: PriceReference): PriceRulesText {
  const { asset, comparator, strikeUsd, observationTimestamp } = reference;
  const when = utcLabel(observationTimestamp);
  const label = `${asset.name} (${asset.symbol.toUpperCase()})`;
  const strike = `${strikeUsd} USD`;
  const request = `CoinGecko API ${settlementRequest(reference)}`;
  const price =
    asset.kind === "coin"
      ? `the CoinGecko USD price of ${label} at ${when}: the "prices" point timestamped exactly ${observationTimestamp * 1000} ms in ${request}, or, if that point is missing, the latest point in the 60 minutes before it`
      : `the USD price of ${label} (mint ${asset.tokenAddress}) in Solana pool ${asset.poolAddress} at ${when}: the close of the hourly candle that opens at ${observationTimestamp - HOUR_SECONDS} (Unix seconds) in ${request}, or, if that candle is missing, the close of the latest candle in the 24 hours before it`;
  const missing =
    asset.kind === "coin"
      ? `CoinGecko has no ${asset.symbol.toUpperCase()} price point in the 60 minutes up to ${when}`
      : `CoinGecko has no candle for that pool in the 24 hours up to ${when}, or no longer tracks the pool`;
  return {
    question: `Will ${label} trade ${word(comparator)} ${strike} at ${when}?`,
    description: `Settles on ${price}. Prices come from CoinGecko; a tie with the strike resolves NO.`,
    resolutionSource: `${request} (${referencePageUrl(asset)})`,
    yesCriteria: `Resolve YES if ${price} is strictly ${word(comparator)} ${strike}.`,
    noCriteria: `Resolve NO if that price is ${comparator === "above" ? "at or below" : "at or above"} ${strike}.`,
    invalidCriteria: `Resolve Invalid if ${missing}.`,
    evidenceRequirements:
      "Give the full API request, the selected timestamp and price exactly as returned, and when the response was retrieved (at least 15 minutes after the observation time).",
    conflictingEvidencePolicy:
      "CoinGecko's API response is authoritative. A different source, or another CoinGecko page, does not override it. If CoinGecko revises the point before finalization, the resolver uses the revised value and documents both.",
  };
}
