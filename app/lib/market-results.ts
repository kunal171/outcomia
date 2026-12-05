/** What each trader gets from a market's result, proposed or final. A
 * trader's result is their net cash from the market (trades, splits and
 * merges; negative when they paid in more) plus every contract they hold
 * times that outcome's payout. The indexer computes final profit the same
 * way, so the two agree once the market resolves. */

/** A binary (`yes`, `no`, `invalid`) or multi-outcome (`winner`, `invalid`)
 * result as the program and indexer encode it. */
export type MarketOutcome = Record<string, unknown>;

/** The winning index of a multi-outcome result, whichever way the tuple is
 * encoded (`[[i]]`, `[i]` or `{ 0: [i] }`). */
export function winnerIndex(outcome: MarketOutcome): number | null {
  if (!("winner" in outcome)) return null;
  let v: unknown = outcome.winner;
  for (let depth = 0; depth < 3; depth++) {
    if (typeof v === "number") return v;
    if (Array.isArray(v)) v = v[0];
    else if (v && typeof v === "object" && "0" in v)
      v = (v as Record<string, unknown>)["0"];
    else return null;
  }
  return typeof v === "number" ? v : null;
}

/** Payout per contract for each outcome index (binary: YES 0, NO 1). Invalid
 * pays every outcome an equal share, rounded down like the program. Null for
 * an outcome this code doesn't recognise. */
export function outcomePayouts(
  outcome: MarketOutcome,
  outcomeCount: number,
  payoutPerContract: bigint,
): bigint[] | null {
  if (!Number.isInteger(outcomeCount) || outcomeCount < 2) return null;
  const none = () => Array.from({ length: outcomeCount }, () => BigInt(0));
  if ("invalid" in outcome)
    return Array.from(
      { length: outcomeCount },
      () => payoutPerContract / BigInt(outcomeCount),
    );
  const winner =
    "yes" in outcome ? 0 : "no" in outcome ? 1 : winnerIndex(outcome);
  if (winner === null || winner < 0 || winner >= outcomeCount) return null;
  const payouts = none();
  payouts[winner] = payoutPerContract;
  return payouts;
}

/** A trader's payout and net result under `payouts`. Holdings and cash are
 * atom strings from the indexer. */
export function traderResult(
  holdings: readonly { outcome: string; contracts: string }[],
  netCash: string | null,
  payouts: readonly bigint[],
): { payout: bigint; net: bigint | null } {
  let payout = BigInt(0);
  for (const h of holdings) {
    const index = Number(h.outcome);
    if (!Number.isInteger(index) || !/^-?\d+$/.test(h.contracts)) continue;
    payout += BigInt(h.contracts) * (payouts[index] ?? BigInt(0));
  }
  if (netCash === null) return { payout, net: null };
  const cash = /^-?\d+$/.test(netCash) ? BigInt(netCash) : BigInt(0);
  return { payout, net: cash + payout };
}

/** The market's result as far as it is known: proposed (still under review)
 * or final, with each outcome's payout per contract. */
export interface TradersResult {
  final: boolean;
  /** The outcome's name, such as "YES" or "Below 100k". */
  label: string;
  payouts: readonly bigint[];
}

/** The final result if there is one, else the proposed one, else null.
 * `labels` names each outcome (binary: YES, NO). */
export function marketResult(
  final: MarketOutcome | null | undefined,
  proposed: MarketOutcome | null | undefined,
  labels: readonly string[],
  payoutPerContract: bigint,
): TradersResult | null {
  const outcome = final ?? proposed;
  if (!outcome) return null;
  const payouts = outcomePayouts(outcome, labels.length, payoutPerContract);
  if (!payouts) return null;
  const index =
    "yes" in outcome ? 0 : "no" in outcome ? 1 : winnerIndex(outcome);
  return {
    final: !!final,
    label: "invalid" in outcome ? "Invalid" : (labels[index ?? -1] ?? "?"),
    payouts,
  };
}
