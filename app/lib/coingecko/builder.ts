/** Turns the price-market builder's choices into a rules draft. Pure, so
 * the generated terms are tested exactly as they will be hashed. */
import type { PredictionRulesDraft } from "../prediction-rules-draft";
import { compareDecimal, decimalFromNumber, isDecimal } from "./decimal";
import {
  HOUR_SECONDS,
  PRICE_MARKET_REVIEW_SECONDS,
  PRICE_REFERENCE_KEY,
  priceReferenceFromRules,
  priceMarketName,
  priceRulesText,
  SETTLEMENT_DELAY_SECONDS,
  type Comparator,
  type PriceAsset,
  type PriceReference,
} from "./price-reference";

/** The soonest observation time a new market may use. */
export const MIN_LEAD_SECONDS = 2 * HOUR_SECONDS;
/** Trading closes this long before the observation time. */
export const CLOSE_LEAD_SECONDS = HOUR_SECONDS;
const DAY = 24 * HOUR_SECONDS;

/** A round strike near the current price: three significant digits. */
export function defaultStrike(priceUsd: string): string {
  const n = Number(priceUsd);
  if (!Number.isFinite(n) || n <= 0) return "";
  return decimalFromNumber(Number(n.toPrecision(3)));
}

/** "YYYY-MM-DD" plus an hour, both UTC, as Unix seconds. */
export function observationFrom(date: string, hour: number): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!match || !Number.isInteger(hour) || hour < 0 || hour > 23) return null;
  const ms = Date.UTC(+match[1], +match[2] - 1, +match[3], hour);
  return Number.isFinite(ms) ? ms / 1000 : null;
}

/** The next midnight UTC at least a day ahead, as "YYYY-MM-DD". */
export function defaultObservationDate(nowSeconds: number): string {
  const next = Math.floor(nowSeconds / DAY + 1) * DAY + DAY;
  return new Date(next * 1000).toISOString().slice(0, 10);
}

/** A `datetime-local` value in the browser's zone, as the rules editor uses. */
export function localInputValue(seconds: number): string {
  const d = new Date(seconds * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export type BuildResult =
  { ok: true; reference: PriceReference } | { ok: false; error: string };

export function buildPriceReference(
  asset: PriceAsset,
  comparator: Comparator,
  strike: string,
  observation: number | null,
  nowSeconds: number,
): BuildResult {
  const strikeUsd = strike.trim();
  if (!isDecimal(strikeUsd) || compareDecimal(strikeUsd, "0") <= 0)
    return {
      ok: false,
      error: "Enter the strike as a positive number, like 150 or 0.0025.",
    };
  if (strikeUsd.replace(".", "").length > 30)
    return { ok: false, error: "Use at most 30 digits for the strike." };
  if (observation === null)
    return { ok: false, error: "Choose the observation date and hour." };
  if (observation < nowSeconds + MIN_LEAD_SECONDS)
    return {
      ok: false,
      error: "The observation time must be at least 2 hours from now.",
    };
  return {
    ok: true,
    reference: {
      version: 1,
      provider: "coingecko",
      asset,
      comparator,
      strikeUsd,
      observationTimestamp: observation,
    },
  };
}

export interface PriceTerms {
  name: string;
  draft: PredictionRulesDraft;
}

/** The draft with the price market's wording, times and reference applied.
 * Other additional rules are kept; an earlier price reference is replaced.
 * Fallback times follow the observation time (one day, then three days
 * after it), so applying a later date never leaves them before the close. */
export function applyPriceTerms(
  draft: PredictionRulesDraft,
  reference: PriceReference,
): PriceTerms {
  const text = priceRulesText(reference);
  const at = reference.observationTimestamp;
  return {
    name: priceMarketName(reference),
    draft: {
      ...draft,
      ...text,
      // Trading stops an hour early: near the observation the price is
      // almost known, so late trades would only pick off resting orders.
      closeTime: localInputValue(at - CLOSE_LEAD_SECONDS),
      resolutionDelaySeconds: String(PRICE_MARKET_REVIEW_SECONDS),
      earliestResolutionTime: localInputValue(at + SETTLEMENT_DELAY_SECONDS),
      fallbackAvailableTime: localInputValue(at + DAY),
      fallbackDeadlineTime: localInputValue(at + 3 * DAY),
      additionalRules: [
        ...draft.additionalRules.filter(
          (row) => row.key !== PRICE_REFERENCE_KEY,
        ),
        {
          id: `${PRICE_REFERENCE_KEY}-${at}`,
          key: PRICE_REFERENCE_KEY,
          type: "json",
          value: JSON.stringify(reference),
        },
      ],
    },
  };
}

/** Why a serialized rules document with a price reference cannot be used as
 * is, or null. Trading must stop an hour before the observation time, and nobody may
 * propose before the settlement point is final. */
export function priceTermsIssue(json: string | null): string | null {
  if (!json) return null;
  let doc: { closeTimestamp?: unknown; earliestResolutionTimestamp?: unknown };
  try {
    doc = JSON.parse(json);
  } catch {
    return null;
  }
  const reference = priceReferenceFromRules(doc);
  if (!reference) return null;
  const at = reference.observationTimestamp;
  if (
    typeof doc.closeTimestamp === "number" &&
    doc.closeTimestamp > at - CLOSE_LEAD_SECONDS
  )
    return "Trading must close at least an hour before the price observation time.";
  const earliest =
    typeof doc.earliestResolutionTimestamp === "number"
      ? doc.earliestResolutionTimestamp
      : doc.closeTimestamp;
  if (typeof earliest === "number" && earliest < at + SETTLEMENT_DELAY_SECONDS)
    return "The earliest resolution must be at least 15 minutes after the price observation time.";
  return null;
}
