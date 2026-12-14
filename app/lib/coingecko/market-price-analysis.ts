import type { LoadedRules } from "../rules-document";
import {
  PRICE_REFERENCE_KEY,
  priceReferenceFromRules,
  type PriceAsset,
  type PriceReference,
} from "./price-reference";

type Coin = Extract<PriceAsset, { kind: "coin" }>;
export type MarketPriceAnalysis =
  | { kind: "settlement"; reference: PriceReference }
  | { kind: "context"; assets: PriceAsset[]; observationTimestamp?: number };

/** Fixed CoinGecko IDs for the assets covered by the legacy price slate. */
const contextCoins: readonly Coin[] = [
  { kind: "coin", coinId: "bitcoin", name: "Bitcoin", symbol: "BTC" },
  { kind: "coin", coinId: "ethereum", name: "Ethereum", symbol: "ETH" },
  { kind: "coin", coinId: "solana", name: "Solana", symbol: "SOL" },
];
const priceQuestion =
  /\b(?:daily close|usd price|spot price|trade (?:at or )?(?:above|below))\b/i;

/** Selects analysis from hash-verified rules. Legacy rules can identify coins for
 * charts, but only an explicit priceReference can drive the settlement view. */
export function marketPriceAnalysis(
  rules: LoadedRules,
  marketKind: "binary" | "multi" = "binary",
): MarketPriceAnalysis | null {
  if (!rules.verified) return null;
  const reference = priceReferenceFromRules(rules.doc);
  if (reference) return marketKind === "binary"
    ? { kind: "settlement", reference }
    : { kind: "context", assets: [reference.asset], observationTimestamp: reference.observationTimestamp };

  const doc = rules.doc as {
    question?: unknown;
    resolutionSource?: unknown;
    additionalRules?: unknown;
  } | null;
  if (!doc || typeof doc.question !== "string" || !priceQuestion.test(doc.question)
    || typeof doc.resolutionSource !== "string" || !/\bcoingecko\b/i.test(doc.resolutionSource)) {
    return null;
  }
  // A malformed settlement reference should never be presented as a legacy rule.
  if (doc.additionalRules && typeof doc.additionalRules === "object"
    && Object.hasOwn(doc.additionalRules, PRICE_REFERENCE_KEY)) return null;

  const words = new Set(doc.question.toLowerCase().match(/[a-z]+/g));
  const assets = contextCoins.filter(({ name, symbol }) =>
    words.has(name.toLowerCase()) || words.has(symbol.toLowerCase()),
  );
  return assets.length ? { kind: "context", assets } : null;
}
