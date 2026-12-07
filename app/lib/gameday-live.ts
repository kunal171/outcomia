/** GameDay live: in-play markets of one match that admins and their bots
 * pause, clear, reopen and settle as the match goes. See the program's
 * instructions/live_markets.rs. */
import { BN, utils, type Program } from "@anchor-lang/core";
import {
  PublicKey,
  Transaction,
  type TransactionInstruction,
} from "@solana/web3.js";
import { PROGRAM_ID } from "./solana";
import { deriveAdminRecordPda } from "./outcomia";
import { disputeConfigPda, marketDisputePda } from "./disputes";
import {
  optionalAccounts,
  sharedBookPda,
  sharedLevelPda,
  traderAccounts,
  type Outcome,
  type SharedLevel,
  type SharedOrder,
  type SharedSnapshot,
  type Side,
} from "./shared";

const address = (seed: string, ...parts: Uint8Array[]) =>
  PublicKey.findProgramAddressSync(
    [Buffer.from(seed), ...parts.map((p) => Buffer.from(p))],
    PROGRAM_ID,
  )[0];
export const liveMarketPda = (market: PublicKey) =>
  address("live_market", market.toBytes());
export const liveOperatorPda = (operator: PublicKey) =>
  address("live_operator", operator.toBytes());

export interface LiveMarketAccount {
  market: PublicKey;
  fixtureId: BN;
  registeredBy: PublicKey;
}
type LiveReader = {
  liveMarket: {
    all(
      filters: { memcmp: { offset: number; bytes: string } }[],
    ): Promise<{ publicKey: PublicKey; account: LiveMarketAccount }[]>;
  };
  liveOperator: {
    fetchNullable(key: PublicKey): Promise<object | null>;
  };
};
const reader = (p: Program) => p.account as unknown as LiveReader;

/** Where `fixture_id` sits: after the discriminator and the market key. */
export const FIXTURE_ID_OFFSET = 8 + 32;

/** The live markets of one fixture, read straight from the chain. */
export async function liveMarketsOf(p: Program, fixtureId: number) {
  const bytes = utils.bytes.bs58.encode(
    new BN(fixtureId).toArrayLike(Buffer, "le", 8),
  );
  const rows = await reader(p).liveMarket.all([
    { memcmp: { offset: FIXTURE_ID_OFFSET, bytes } },
  ]);
  return rows.map((r) => r.account.market);
}

/** Every GameDay live market's address. LiveMarket accounts are never
 * closed, so a market stays marked after it settles. */
export async function allLiveMarkets(p: Program) {
  const rows = await reader(p).liveMarket.all([]);
  return rows.map((r) => r.account.market.toBase58());
}

/** Every GameDay live market's address, grouped by match id. */
export async function liveMarketsByFixture(p: Program) {
  const rows = await reader(p).liveMarket.all([]);
  const byFixture = new Map<number, PublicKey[]>();
  for (const { account } of rows) {
    const id = account.fixtureId.toNumber();
    byFixture.set(id, [...(byFixture.get(id) ?? []), account.market]);
  }
  return byFixture;
}

/** Whether `key` holds the live-operator role. Admins act through their
 * admin record instead. */
export async function isLiveOperator(p: Program, key: PublicKey) {
  return !!(await reader(p).liveOperator.fetchNullable(liveOperatorPda(key)));
}

export type LiveState =
  "draft" | "trading" | "paused" | "result" | "paid" | "closed";

interface MarketView {
  status: Record<string, object>;
  closeTs: BN;
  proposal: { proposedAt: BN } | null;
}

/** Where one live market stands at `now` (Unix seconds): trading, paused by
 * an operator, closed (its close time passed with no result yet), result
 * proposed and waiting for payout, or paid out. */
export function liveState(m: MarketView, now: number): LiveState {
  const status = Object.keys(m.status)[0];
  if (status === "resolved") return "paid";
  if (status === "proposed") return "result";
  if (status === "draft") return "draft";
  const open = now < m.closeTs.toNumber();
  if (status === "open") return open ? "trading" : "closed";
  return open && !m.proposal ? "paused" : "closed";
}

/** The order a match page lists live markets in: trading first, then the
 * other undecided ones, then settled ones (result in, then paid out). */
const LIVE_ORDER: readonly LiveState[] = [
  "trading",
  "paused",
  "draft",
  "closed",
  "result",
  "paid",
];
export const liveOrder = (a: LiveState, b: LiveState) =>
  LIVE_ORDER.indexOf(a) - LIVE_ORDER.indexOf(b);
/** Whether a live market's result is known. */
export const isSettled = (state: LiveState) =>
  state === "result" || state === "paid";

/** When a proposed result pays out: after the review delay and the market's
 * dispute window, whichever ends later (Unix seconds). */
export function payoutAt(
  proposedAt: number,
  delaySeconds: number,
  windowSeconds: number,
) {
  return proposedAt + Math.max(delaySeconds, windowSeconds);
}

/** The signer's role record: its admin record, or its live-operator record. */
export function operatorRecord(operator: PublicKey, admin: boolean) {
  return admin ? deriveAdminRecordPda(operator) : liveOperatorPda(operator);
}
function liveAccounts(operator: PublicKey, admin: boolean, market: PublicKey) {
  return {
    operator,
    operatorRecord: operatorRecord(operator, admin),
    market,
    liveMarket: liveMarketPda(market),
  };
}

export const pauseLive = (
  p: Program,
  operator: PublicKey,
  admin: boolean,
  market: PublicKey,
) =>
  p.methods
    .pauseLivePrediction()
    .accountsStrict(liveAccounts(operator, admin, market))
    .instruction();

export const resumeLive = (
  p: Program,
  operator: PublicKey,
  admin: boolean,
  market: PublicKey,
) =>
  p.methods
    .resumeLivePrediction()
    .accountsStrict({
      ...liveAccounts(operator, admin, market),
      book: sharedBookPda(market),
    })
    .instruction();

export type LiveOutcome = "yes" | "no" | "invalid";
export const settleLive = (
  p: Program,
  operator: PublicKey,
  admin: boolean,
  market: PublicKey,
  outcome: LiveOutcome,
  evidence: { uri: string; hash: number[] },
  correction = false,
) =>
  p.methods
    .settleLivePrediction(
      { [outcome]: {} },
      evidence.uri,
      evidence.hash,
      correction,
    )
    .accountsStrict({
      ...liveAccounts(operator, admin, market),
      disputeConfig: disputeConfigPda(),
      dispute: marketDisputePda(market),
    })
    .instruction();

export const registerLive = (
  p: Program,
  admin: PublicKey,
  market: PublicKey,
  fixtureId: number,
) =>
  p.methods
    .registerLivePrediction(new BN(fixtureId))
    .accountsStrict({
      admin,
      adminRecord: deriveAdminRecordPda(admin),
      market,
      liveMarket: liveMarketPda(market),
      disputeConfig: disputeConfigPda(),
      dispute: marketDisputePda(market),
      systemProgram: new PublicKey("11111111111111111111111111111111"),
    })
    .instruction();

export const addLiveOperator = (
  p: Program,
  admin: PublicKey,
  operator: PublicKey,
) =>
  p.methods
    .addLiveOperator(operator)
    .accountsStrict({
      admin,
      adminRecord: deriveAdminRecordPda(admin),
      liveOperator: liveOperatorPda(operator),
      systemProgram: new PublicKey("11111111111111111111111111111111"),
    })
    .instruction();

export const removeLiveOperator = (
  p: Program,
  admin: PublicKey,
  operator: PublicKey,
) =>
  p.methods
    .removeLiveOperator()
    .accountsStrict({
      admin,
      adminRecord: deriveAdminRecordPda(admin),
      liveOperator: liveOperatorPda(operator),
    })
    .instruction();

type Row<T> = { publicKey: PublicKey; account: T };

/** The order of cancellations that empties a paused book with every queue
 * hint known up front: within each outcome and side, the worst price level
 * first, and within a level the newest order first. Each cancellation then
 * removes a queue's tail (no next order) and, for a level's last order, a
 * level with no worse neighbour left, so the hints taken from one snapshot
 * stay exact as the earlier cancellations land. */
export function liveCancelPlan(
  orders: Row<SharedOrder>[],
  levels: Row<SharedLevel>[],
) {
  const open = orders.filter((o) => o.account.status.open);
  const byKey = new Map(open.map((o) => [o.publicKey.toBase58(), o]));
  const steps: {
    order: Row<SharedOrder>;
    level: Row<SharedLevel>;
    last: boolean;
  }[] = [];
  const sorted = [...levels]
    .filter((l) => !l.account.orderCount.isZero())
    .sort((a, b) => {
      const sa = slot(a.account),
        sb = slot(b.account);
      if (sa !== sb) return sa < sb ? -1 : 1;
      // Worst first: the lowest bid, the highest ask.
      const bid = "bid" in a.account.side;
      return bid
        ? a.account.price.cmp(b.account.price)
        : b.account.price.cmp(a.account.price);
    });
  for (const level of sorted) {
    const queue: Row<SharedOrder>[] = [];
    let next = level.account.firstOrder;
    while (next) {
      const row = byKey.get(next.toBase58());
      if (!row) throw new Error("Order book changed; refresh and try again");
      queue.push(row);
      next = row.account.nextOrder;
    }
    for (let i = queue.length - 1; i >= 0; i--)
      steps.push({ order: queue[i], level, last: i === 0 });
  }
  return steps;
}
const slot = (l: Pick<SharedLevel, "outcome" | "side">) =>
  `${Object.keys(l.outcome)[0]}:${Object.keys(l.side)[0]}`;

/** Cancels every resting order of a paused live market, refunding each
 * owner. Send the instructions in order; they may span several transactions. */
export async function cancelAllLive(
  p: Program,
  s: SharedSnapshot,
  operator: PublicKey,
  admin: boolean,
): Promise<TransactionInstruction[]> {
  const market = s.book.market;
  const out: TransactionInstruction[] = [];
  for (const { order, level, last } of liveCancelPlan(s.orders, s.levels)) {
    const o = order.account,
      l = level.account;
    const outcome = Object.keys(o.outcome)[0] as Outcome,
      side = Object.keys(o.side)[0] as Side;
    out.push(
      await p.methods
        .cancelLiveOrder()
        .accountsPartial(
          optionalAccounts({
            ...liveAccounts(operator, admin, market),
            book: s.key,
            ...traderAccounts(s.book, o.owner),
            order: order.publicKey,
            priceLevel: o.priceLevel,
            previousOrder: o.previousOrder,
            nextOrder: null,
            betterLevel:
              last && l.betterPrice
                ? sharedLevelPda(s.key, outcome, side, l.betterPrice)
                : null,
            worseLevel: null,
            levelRentRecipient: last ? l.rentPayer : null,
          }),
        )
        .instruction(),
    );
  }
  return out;
}

/** Packs instructions, in order, into as few transactions as fit the packet
 * limit. Each still needs a recent blockhash when it is sent. */
export function packTransactions(
  instructions: TransactionInstruction[],
  payer: PublicKey,
) {
  const fits = (tx: Transaction) => {
    tx.feePayer = payer;
    tx.recentBlockhash = PublicKey.default.toBase58();
    try {
      tx.serialize({ requireAllSignatures: false, verifySignatures: false });
      return true;
    } catch {
      return false;
    }
  };
  const out: Transaction[] = [];
  let current: TransactionInstruction[] = [];
  for (const ix of instructions) {
    if (current.length && !fits(new Transaction().add(...current, ix))) {
      out.push(new Transaction().add(...current));
      current = [];
    }
    current.push(ix);
  }
  if (current.length) out.push(new Transaction().add(...current));
  return out;
}
