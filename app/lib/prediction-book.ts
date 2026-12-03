/** Read a bounded public depth snapshot by following canonical price links. */
import { BN } from "@anchor-lang/core";
import { PublicKey } from "@solana/web3.js";
import {
  derivePredictionPriceLevelPda,
  predictionBestPrice,
  type PredictionOrderBookAccount,
  type PredictionOutcome,
  type PredictionPriceLevelAccount,
} from "./prediction";
import { type OrderSide } from "./outcomia";

export const PREDICTION_DEPTH_LIMIT = 20;
export interface PredictionDepth {
  levels: PredictionPriceLevelAccount[];
  hasMore: boolean;
}

/** Inputs: book root, selected outcome/side and its account reader.
 * Returns up to 20 aggregated levels, best first, with an explicit depth limit.
 * Errors: missing accounts, RPC failure, invalid identity, totals or links.
 * Reads are not a single-slot snapshot: a concurrent splice asks the UI to
 * refresh rather than presenting an incomplete read as an empty book.
 */
export async function readPredictionDepth(
  reader: {
    fetchNullable(
      address: PublicKey,
    ): Promise<PredictionPriceLevelAccount | null>;
  },
  market: PublicKey,
  book: PredictionOrderBookAccount,
  outcome: PredictionOutcome,
  side: OrderSide,
): Promise<PredictionDepth> {
  if (!book.market.equals(market)) throw new Error("Book ownership mismatch");
  const levels: PredictionPriceLevelAccount[] = [];
  let price = predictionBestPrice(book, outcome, side);
  let previous: BN | null = null;
  while (price && levels.length < PREDICTION_DEPTH_LIMIT) {
    const value = await reader.fetchNullable(
      derivePredictionPriceLevelPda(market, outcome, side, price),
    );
    if (
      !value ||
      !value.market.equals(market) ||
      !(outcome in value.outcome) ||
      !(side in value.side) ||
      !value.price.eq(price) ||
      price.lten(0) ||
      value.orderCount.lten(0) ||
      value.totalRemainingQuantity.lten(0) ||
      !value.firstOrder ||
      !value.lastOrder ||
      (previous
        ? !value.betterPrice?.eq(previous)
        : value.betterPrice !== null) ||
      (value.worsePrice &&
        (side === "bid"
          ? value.worsePrice.gte(price)
          : value.worsePrice.lte(price)))
    )
      throw new Error(
        "Order book changed or contains invalid links; refresh depth",
      );
    levels.push(value);
    previous = price;
    price = value.worsePrice;
  }
  return { levels, hasMore: price !== null };
}

/** Basis points per whole; depth fractions keep four decimal places. */
const DEPTH_BASIS_POINTS = 10000;

/** Negative sizes are not resting liquidity, so they count as nothing. */
const restingContracts = (quantity: bigint): bigint =>
  quantity > BigInt(0) ? quantity : BigInt(0);

/** Cumulative size per row, best price first, as a share of `scale`.
 * `scale` defaults to this side's own total; callers pass the larger of the
 * two sides' totals so bids and asks are drawn on one scale. Results are
 * floored to four decimals and capped at 1. Bigint math keeps large books
 * exact. Empty input, zero or negative scale and zero sizes give zeros.
 */
export function depthFractions(
  quantities: readonly bigint[],
  scale?: bigint,
): number[] {
  const sizes = quantities.map(restingContracts);
  const total = sizes.reduce((sum, size) => sum + size, BigInt(0));
  const denominator = scale ?? total;
  if (denominator <= BigInt(0)) return sizes.map(() => 0);
  const basisPoints = BigInt(DEPTH_BASIS_POINTS);
  let cumulative = BigInt(0);
  return sizes.map((size) => {
    cumulative += size;
    const capped = cumulative < denominator ? cumulative : denominator;
    return Number((capped * basisPoints) / denominator) / DEPTH_BASIS_POINTS;
  });
}
