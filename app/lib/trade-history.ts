/** A wallet's fills as trades: one order can fill against several makers in one
 * transaction, so fills sharing everything but their size are added up. */
import type { TraderStats } from "./graphql/social";

type Fill = TraderStats["recentTrades"][number];
export type Trade = Omit<Fill, "contracts"> & {
  bought: boolean;
  /** Contracts traded, always positive; spot amounts are base atoms. */
  quantity: bigint;
};

/** Inputs: fills, newest first. Returns: trades in the same order. */
export function tradesFromFills(fills: Fill[]): Trade[] {
  const trades = new Map<string, Trade>();
  for (const { contracts, ...fill } of fills) {
    const signed = BigInt(contracts);
    const bought = signed > BigInt(0);
    const quantity = bought ? signed : -signed;
    const key = [
      fill.signature,
      fill.market,
      fill.outcome,
      fill.price,
      fill.role,
      bought,
    ].join();
    const trade = trades.get(key);
    if (trade) trade.quantity += quantity;
    else trades.set(key, { ...fill, bought, quantity });
  }
  return [...trades.values()];
}

export const tradeHref = ({ kind, market }: Pick<Trade, "kind" | "market">) =>
  kind === "MULTI"
    ? `/predictions/multi/${market}`
    : kind === "SPOT"
      ? `/markets/${market}`
      : `/predictions/${market}`;
