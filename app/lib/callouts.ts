/** Callouts: a public buy order shared as a link, so one friend can take the
 * other side. The order is an ordinary resting bid on the market's shared
 * book; the taker buys the opposite outcome and complementary matching pairs
 * them into complete sets. Nothing reserves the order for one person. */
import { BN, type Program } from "@anchor-lang/core";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { PublicKey, type TransactionInstruction } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID } from "./outcomia";
import { buildSetup, readMissing } from "./trading-setup";
import {
  assetBalancePda,
  assetCustody,
  buildSharedTrade,
  sharedAccounts,
  sharedBookPda,
  sharedOrderPda,
  type SharedBook,
  type SharedOrder,
  type SharedSnapshot,
} from "./shared";

export type CalloutOutcome = "yes" | "no";
export type CalloutState =
  "open" | "partly" | "taken" | "withdrawn" | "closed" | "resolved";

/** Shortest link that still names both the market and the order. */
export const calloutPath = (market: PublicKey, orderId: BN) =>
  `/c/${market.toBase58()}/${orderId.toString()}`;

/** Order IDs are u64; reject anything else before deriving an address. */
export function parseOrderId(value: string): BN | null {
  if (!/^\d{1,20}$/.test(value)) return null;
  const id = new BN(value);
  return id.bitLength() > 64 ? null : id;
}

export const outcomeOf = (order: Pick<SharedOrder, "outcome">) =>
  ("yes" in order.outcome ? "yes" : "no") as CalloutOutcome;
export const otherOutcome = (outcome: CalloutOutcome): CalloutOutcome =>
  outcome === "yes" ? "no" : "yes";

/** Reads one order of a public market's book and checks it is a callout:
 * a buy of YES or NO on that same book. */
export async function readCallout(
  program: Program,
  market: PublicKey,
  orderId: BN,
) {
  const accounts = sharedAccounts(program);
  const bookKey = sharedBookPda(market);
  const address = sharedOrderPda(bookKey, orderId);
  const [book, order] = await Promise.all([
    accounts.sharedBook.fetchNullable(bookKey),
    accounts.sharedOrder.fetchNullable(address),
  ]);
  if (!book || !order) return null;
  if (
    !book.market.equals(market) ||
    !order.book.equals(bookKey) ||
    !order.market.equals(market) ||
    !order.orderId.eq(orderId) ||
    !("prediction" in book.kind) ||
    !("bid" in order.side) ||
    !("yes" in order.outcome || "no" in order.outcome)
  )
    throw new Error("This link is not a callout.");
  return { address, bookKey, book, order };
}
export type Callout = NonNullable<Awaited<ReturnType<typeof readCallout>>>;

/** Money on each side, in collateral atoms. Prediction quantities are whole
 * contracts, so a value is just price × contracts. */
export function calloutTerms(
  order: Pick<
    SharedOrder,
    "outcome" | "price" | "quantity" | "remainingQuantity"
  >,
  book: Pick<SharedBook, "payoutPerContract">,
  feeBps: number,
) {
  const contracts = order.remainingQuantity;
  const takerPrice = book.payoutPerContract.sub(order.price);
  const takerCost = takerPrice.mul(contracts);
  return {
    callerOutcome: outcomeOf(order),
    takerOutcome: otherOutcome(outcomeOf(order)),
    contracts,
    callerPrice: order.price,
    takerPrice,
    callerStake: order.price.mul(contracts),
    takerCost,
    /** The program rounds the taker fee up. */
    takerFee: takerCost.muln(feeBps).addn(9_999).divn(10_000),
    /** What the winner of each side collects per contract set. */
    payout: book.payoutPerContract.mul(contracts),
  };
}

/** What a viewer should be told about the callout right now. */
export function calloutState(
  order: Pick<SharedOrder, "status" | "quantity" | "remainingQuantity">,
  market: {
    status: object;
    closeTs: BN;
    finalOutcome: object | null;
  },
  nowSeconds: number,
): CalloutState {
  if ("resolved" in market.status && market.finalOutcome) return "resolved";
  if ("filled" in order.status) return "taken";
  if ("canceled" in order.status)
    return order.remainingQuantity.lt(order.quantity) ? "taken" : "withdrawn";
  if (!("open" in market.status) || market.closeTs.lten(nowSeconds))
    return "closed";
  return order.remainingQuantity.lt(order.quantity) ? "partly" : "open";
}

/** A callout must rest, not trade: if the price already crosses another
 * order, the caller should take that order instead. */
export async function planCallout(
  program: Program,
  snapshot: SharedSnapshot,
  owner: PublicKey,
  outcome: CalloutOutcome,
  price: BN,
  contracts: BN,
  prefix: TransactionInstruction[],
) {
  const plan = await buildSharedTrade(
    program,
    snapshot,
    owner,
    outcome,
    "bid",
    price,
    contracts,
    prefix,
    true,
  );
  if (plan.fills > 0 || plan.remaining.gtn(0)) {
    const now = buyNowPrice(snapshot, outcome) ?? price;
    throw new CalloutCrossesError(now, now.sub(snapshot.book.priceTick));
  }
  if (plan.instructions.length !== 1)
    throw new Error("The callout does not fit one transaction.");
  return {
    instruction: plan.instructions[0],
    orderId: snapshot.book.nextOrderId,
  };
}

/** Cheapest way to buy `outcome` now, read from the live price levels: its
 * own lowest ask, or payout minus the other outcome's highest bid. */
export function buyNowPrice(snapshot: SharedSnapshot, outcome: CalloutOutcome) {
  const live = snapshot.levels
    .map((level) => level.account)
    .filter((level) => level.orderCount.gtn(0));
  const other = otherOutcome(outcome);
  const candidates = [
    ...live
      .filter((l) => outcome in l.outcome && "ask" in l.side)
      .map((l) => l.price),
    ...live
      .filter((l) => other in l.outcome && "bid" in l.side)
      .map((l) => snapshot.book.payoutPerContract.sub(l.price)),
  ];
  return candidates.length
    ? candidates.reduce((a, b) => (a.lt(b) ? a : b))
    : null;
}

/** The price would trade at once with an existing order, so it can't wait
 * for a friend. `now` is what buying immediately costs; `highest` is the
 * highest price that still rests (zero or less means none does). */
export class CalloutCrossesError extends Error {
  constructor(
    readonly now: BN,
    readonly highest: BN,
  ) {
    super(
      "Someone already sells this side for less, so your callout would trade at once with them instead of waiting for your friend.",
    );
  }
}

export class CalloutNotFirstError extends Error {
  constructor() {
    super(
      "Another order is ahead of this callout at a better or equal price, so your trade would fill against someone else. Refresh later, or trade on the market page.",
    );
  }
}

/** Takes the whole remaining callout in one fill. The program always fills
 * the first order of the best price, so the plan is refused unless that order
 * is the callout; otherwise the taker would trade with a stranger. */
export async function planTake(
  program: Program,
  snapshot: SharedSnapshot,
  owner: PublicKey,
  callout: Pick<Callout, "address" | "order" | "book">,
  prefix: TransactionInstruction[],
) {
  const { order, book } = callout;
  if (order.owner.equals(owner))
    throw new Error("This is your own callout. Share the link instead.");
  if (!("open" in order.status) || order.remainingQuantity.isZero())
    throw new Error("This callout is no longer open.");
  const terms = calloutTerms(order, book, 0);
  const plan = await buildSharedTrade(
    program,
    snapshot,
    owner,
    terms.takerOutcome,
    "bid",
    terms.takerPrice,
    order.remainingQuantity,
    prefix,
    true,
  );
  const first = plan.instructions[0];
  // The maker is a fixed account position; the callout may also appear as
  // the next order of a stranger ahead of it, which must not count.
  if (
    plan.fills !== 1 ||
    plan.remaining.gtn(0) ||
    plan.instructions.length !== 1 ||
    !first?.keys[makerOrderIndex(program)]?.pubkey.equals(callout.address)
  )
    throw new CalloutNotFirstError();
  return first;
}

/** Position of `maker_order` in both match instructions' account lists. */
function makerOrderIndex(program: Program) {
  const ix = program.idl.instructions.find(
    // Anchor's client IDL may use camelCase names.
    (i) =>
      ["match_shared_complement", "matchSharedComplement"].includes(i.name),
  );
  const index =
    ix?.accounts.findIndex(
      (a) => "name" in a && ["maker_order", "makerOrder"].includes(a.name),
    ) ?? -1;
  if (index < 0) throw new Error("This app build does not support callouts.");
  return index;
}

/** A callout's address, for links built from an order account. */
export const calloutAddress = (market: PublicKey, orderId: BN) =>
  sharedOrderPda(sharedBookPda(market), orderId);

/** Instructions that let `owner` spend `needed` atoms in this market, put in
 * front of a call or take: missing accounts first, then a deposit of only
 * the shortfall from the wallet's token account. `walletShort` is what the
 * wallet itself still lacks, so the page can offer the faucet instead. */
export async function fundingInstructions(
  program: Program,
  owner: PublicKey,
  market: PublicKey,
  mint: PublicKey,
  needed: BN,
) {
  const target = {
    mints: [mint],
    position: { kind: "binary" as const, market },
  };
  const connection = program.provider.connection;
  const wallet = getAssociatedTokenAddressSync(mint, owner);
  const [missing, balance, token] = await Promise.all([
    readMissing(program, owner, target),
    sharedAccounts(program).assetBalance.fetchNullable(
      assetBalancePda(owner, mint),
    ),
    connection
      .getTokenAccountBalance(wallet, "confirmed")
      .then((r) => new BN(r.value.amount))
      .catch(() => new BN(0)),
  ]);
  const { transaction, omitted } = await buildSetup(
    program,
    owner,
    target,
    missing,
  );
  if (omitted) throw new Error("Account setup does not fit one transaction.");
  const instructions = [...transaction.instructions];
  const free = balance?.free ?? new BN(0);
  const deposit = needed.gt(free) ? needed.sub(free) : new BN(0);
  if (deposit.gt(token))
    return { instructions, walletShort: deposit.sub(token), deposit };
  if (deposit.gtn(0))
    instructions.push(
      await program.methods
        .depositAsset(deposit)
        .accountsPartial({
          ...assetCustody(owner, mint),
          walletToken: wallet,
          tokenProgram: TOKEN_PROGRAM_ID,
        })
        .instruction(),
    );
  return { instructions, walletShort: new BN(0), deposit };
}
