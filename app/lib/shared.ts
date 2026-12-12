import { indexedAccounts, readBookSnapshot } from "./indexed-accounts";
/** Shared custody uses mint/owner PDAs; orders and YES/NO remain tied to one book.
 * Keep this rollout disabled until the program and generated IDL are deployed together. */
import { BN, type Program } from "@anchor-lang/core";
import {
  PublicKey,
  SystemProgram,
  Transaction,
  type TransactionInstruction,
} from "@solana/web3.js";
import { PROGRAM_ID } from "./solana";
import { SelfTradeError } from "./self-trade";
import {
  TOKEN_PROGRAM_ID,
  deriveProtocolConfigPda,
  deriveVaultAuthorityPda,
  getOutcomiaAccounts,
  deriveVaultPda,
} from "./outcomia";
import { derivePredictionPositionPda } from "./prediction";
export const SHARED_BALANCES_ENABLED =
  process.env.NEXT_PUBLIC_SHARED_BALANCES_ENABLED === "true";
export const PREDICTION_RESOLUTION_ENABLED =
  SHARED_BALANCES_ENABLED &&
  process.env.NEXT_PUBLIC_PREDICTION_RESOLUTION_ENABLED === "true";
/** Complementary YES/NO matching needs a program with match_shared_complement.
 * Keep it off until that program is deployed: an older program would reject
 * the instruction and accept crossed resting orders. */
export const COMPLEMENTARY_MATCHING_ENABLED =
  SHARED_BALANCES_ENABLED &&
  process.env.NEXT_PUBLIC_COMPLEMENTARY_MATCHING_ENABLED === "true";
export type Outcome = "spot" | "yes" | "no";
export type Side = "bid" | "ask";
export const MAX_SHARED_MATCHES = 3;
export interface AssetBalance {
  owner: PublicKey;
  mint: PublicKey;
  free: BN;
  locked: BN;
  bump: number;
}
export interface SharedBook {
  market: PublicKey;
  authority: PublicKey;
  kind: { spot?: object; prediction?: object };
  baseMint: PublicKey;
  quoteMint: PublicKey;
  baseDecimals: number;
  quoteDecimals: number;
  priceTick: BN;
  quantityLot: BN;
  payoutPerContract: BN;
  bestPrices: (BN | null)[];
  nextOrderId: BN;
  openOrderCount: BN;
  accruedQuoteFees: BN;
}
export interface SharedOrder {
  owner: PublicKey;
  market: PublicKey;
  book: PublicKey;
  orderId: BN;
  outcome: Record<Outcome, object>;
  side: Record<Side, object>;
  price: BN;
  priceLevel: PublicKey;
  previousOrder: PublicKey | null;
  nextOrder: PublicKey | null;
  quantity: BN;
  remainingQuantity: BN;
  lockedCollateral: BN;
  status: { open?: object; filled?: object; canceled?: object };
}
export interface SharedLevel {
  book: PublicKey;
  market: PublicKey;
  outcome: Record<Outcome, object>;
  side: Record<Side, object>;
  price: BN;
  betterPrice: BN | null;
  worsePrice: BN | null;
  firstOrder: PublicKey | null;
  lastOrder: PublicKey | null;
  orderCount: BN;
  totalRemainingQuantity: BN;
  rentPayer: PublicKey;
}
interface Reader<T> {
  fetchNullable(key: PublicKey): Promise<T | null>;
  all(
    filters?: { memcmp: { offset: number; bytes: string } }[],
  ): Promise<{ publicKey: PublicKey; account: T }[]>;
}
export function sharedAccounts(p: Program) {
  return indexedAccounts(p) as unknown as {
    assetBalance: Reader<AssetBalance>;
    sharedBook: Reader<SharedBook>;
    sharedOrder: Reader<SharedOrder>;
    sharedPriceLevel: Reader<SharedLevel>;
  };
}
function address(seed: string, ...parts: Uint8Array[]) {
  return PublicKey.findProgramAddressSync(
    [Buffer.from(seed), ...parts.map((p) => Buffer.from(p))],
    PROGRAM_ID,
  )[0];
}
export const assetBalancePda = (owner: PublicKey, mint: PublicKey) =>
  address("asset_balance", owner.toBytes(), mint.toBytes());
export const assetVaultPda = (mint: PublicKey) =>
  address("asset_vault", mint.toBytes());
export const assetAuthorityPda = (mint: PublicKey) =>
  address("asset_authority", mint.toBytes());
export const sharedBookPda = (market: PublicKey) =>
  address("shared_book", market.toBytes());
export const sharedOrderPda = (book: PublicKey, id: BN) =>
  address("shared_order", book.toBytes(), id.toArrayLike(Buffer, "le", 8));
export const sharedLevelPda = (
  book: PublicKey,
  outcome: Outcome,
  side: Side,
  price: BN,
) =>
  address(
    "shared_level",
    book.toBytes(),
    Buffer.from(outcome),
    Buffer.from(side),
    price.toArrayLike(Buffer, "le", 8),
  );
/** Club markets trade on a separate book namespace; see docs/clubs.md. */
export const clubBookPda = (market: PublicKey) =>
  address("club_book", market.toBytes());
export const clubMemberPda = (club: PublicKey, wallet: PublicKey) =>
  address("club_member", club.toBytes(), wallet.toBytes());
/** Kept when a wallet stops being a club admin; it blocks ruling for 90 days. */
export const clubAdminExitPda = (club: PublicKey, wallet: PublicKey) =>
  address("club_admin_exit", club.toBytes(), wallet.toBytes());
export const clubFeeConfigPda = () => address("club_fee_config");
/** Trading context of a club market. In members-only markets the program
 * requires current membership for placement and for both sides of every fill;
 * `members` lets the planner explain a blocked queue before signing. */
export interface ClubTrading {
  club: PublicKey;
  clubMarket: PublicKey;
  membersOnly: boolean;
  members: ReadonlySet<string>;
}
export const bookPda = (market: PublicKey, club?: ClubTrading | null) =>
  club ? clubBookPda(market) : sharedBookPda(market);
/** Membership account for `wallet`, passed only where the program reads it. */
const membership = (club: ClubTrading | null | undefined, wallet: PublicKey) =>
  club?.membersOnly ? clubMemberPda(club.club, wallet) : null;
/** Whether an order's owner has left a members-only club market, so anyone
 * may cancel it and it can no longer fill. */
export function departedOrder(
  club: ClubTrading | null | undefined,
  order: Pick<SharedOrder, "owner">,
) {
  return !!club?.membersOnly && !club.members.has(order.owner.toBase58());
}
export function traderAccounts(book: SharedBook, owner: PublicKey) {
  return {
    baseBalance:
      "spot" in book.kind ? assetBalancePda(owner, book.baseMint) : null,
    quoteBalance: assetBalancePda(owner, book.quoteMint),
    position:
      "prediction" in book.kind
        ? derivePredictionPositionPda(book.market, owner)
        : null,
  };
}
/** Anchor encodes an omitted optional account as the program ID sentinel. */
export function optionalAccounts(
  values: Record<string, PublicKey | null>,
): Record<string, PublicKey> {
  return Object.fromEntries(
    Object.entries(values).map(([name, key]) => [name, key ?? PROGRAM_ID]),
  );
}
export const variant = (value: string) => ({ [value]: {} });
export function assetCustody(owner: PublicKey, mint: PublicKey) {
  return {
    owner,
    mint,
    assetBalance: assetBalancePda(owner, mint),
    vaultAuthority: assetAuthorityPda(mint),
    assetVault: assetVaultPda(mint),
  };
}
type BookSnapshot = {
  book: SharedBook;
  orders: { publicKey: PublicKey; account: SharedOrder }[];
  levels: { publicKey: PublicKey; account: SharedLevel }[];
};

/** The book, then its orders and levels: three reads. */
async function separateBookReads(
  a: ReturnType<typeof sharedAccounts>,
  key: PublicKey,
): Promise<BookSnapshot | null> {
  const book = await a.sharedBook.fetchNullable(key);
  if (!book) return null;
  const [orders, levels] = await Promise.all([
    a.sharedOrder.all([{ memcmp: { offset: 72, bytes: key.toBase58() } }]),
    a.sharedPriceLevel.all([{ memcmp: { offset: 8, bytes: key.toBase58() } }]),
  ]);
  return { book, orders, levels };
}

/** Fetch one coherent queue snapshot. Stale links fail on chain; never skip a FIFO maker. */
export async function readSharedBook(
  p: Program,
  market: PublicKey,
  club?: ClubTrading | null,
) {
  const a = sharedAccounts(p),
    key = bookPda(market, club);
  // One consistent indexed snapshot when the indexer serves it; otherwise the
  // book, then its orders and levels, as separate reads.
  // The fee is read with the book: trades quote it and the program refuses
  // a fill if it changed since.
  const [snapshot, config] = await Promise.all([
    readBookSnapshot<SharedBook, SharedOrder, SharedLevel>(p, key, () =>
      separateBookReads(a, key),
    ),
    getOutcomiaAccounts(p).protocolConfig.fetchNullable(
      deriveProtocolConfigPda(),
    ),
  ]);
  if (!snapshot) return null;
  if (!config) throw new Error("Protocol configuration was not found");
  const { book, orders, levels } = snapshot;
  if (!book.market.equals(market))
    throw new Error("Shared book market mismatch");
  for (const r of orders)
    if (
      !r.account.book.equals(key) ||
      !r.account.market.equals(market) ||
      !sharedOrderPda(key, r.account.orderId).equals(r.publicKey)
    )
      throw new Error("Invalid shared order");
  for (const r of levels)
    if (!r.account.book.equals(key) || !r.account.market.equals(market))
      throw new Error("Invalid shared level");
  return { key, book, orders, levels, takerFeeBps: config.takerFeeBps };
}
export type SharedSnapshot = NonNullable<
  Awaited<ReturnType<typeof readSharedBook>>
>;
/** Owner cancellation includes only exact queue neighbors. Lifecycle never gates an exit.
 * On a members-only club book anyone may cancel a departed member's order; the
 * refund always goes to the order's owner. */
export async function cancelShared(
  p: Program,
  s: SharedSnapshot,
  signer: PublicKey,
  key: PublicKey,
  club?: ClubTrading | null,
) {
  const row = s.orders.find((r) => r.publicKey.equals(key));
  if (!row) throw new Error("Order not found; refresh");
  const o = row.account,
    owner = o.owner;
  if (!owner.equals(signer) && !departedOrder(club, o))
    throw new Error("Order owner mismatch");
  const l = s.levels.find((r) => r.publicKey.equals(o.priceLevel))?.account;
  if (!l) throw new Error("Level missing; refresh");
  const outcome = Object.keys(o.outcome)[0] as Outcome,
    side = Object.keys(o.side)[0] as Side;
  const last = l.orderCount.eqn(1);
  const accounts = {
    book: s.key,
    ...traderAccounts(s.book, owner),
    order: key,
    priceLevel: o.priceLevel,
    previousOrder: o.previousOrder,
    nextOrder: o.nextOrder,
    betterLevel:
      last && l.betterPrice
        ? sharedLevelPda(s.key, outcome, side, l.betterPrice)
        : null,
    worseLevel:
      last && l.worsePrice
        ? sharedLevelPda(s.key, outcome, side, l.worsePrice)
        : null,
    levelRentRecipient: last ? l.rentPayer : null,
  };
  if (club)
    return p.methods
      .cancelClubOrder()
      .accountsPartial(
        optionalAccounts({
          canceller: signer,
          clubMarket: club.clubMarket,
          ownerMember: clubMemberPda(club.club, owner),
          ...accounts,
        }),
      )
      .instruction();
  return p.methods
    .cancelSharedOrder()
    .accountsPartial(optionalAccounts({ owner, ...accounts }))
    .instruction();
}
/** Closes an order once it is cancelled or filled, returning its rent to the
 * owner. Add it after `cancelShared` in the same transaction. */
export async function closeFinishedShared(
  p: Program,
  s: SharedSnapshot,
  key: PublicKey,
) {
  const row = s.orders.find((r) => r.publicKey.equals(key));
  if (!row) throw new Error("Order not found; refresh");
  return p.methods
    .closeFinishedSharedOrder()
    .accountsStrict({ order: key, owner: row.account.owner })
    .instruction();
}
/** Lowest price at which `outcome` can currently be bought on a binary book:
 * its own best ask, or payout minus the other outcome's best bid (bought
 * through a complete-set mint), whichever is lower. Null when neither exists.
 * Slots: YES bid 0, YES ask 1, NO bid 2, NO ask 3. */
export function bestBuyPrice(
  book: SharedBook,
  outcome: "yes" | "no",
  complement = COMPLEMENTARY_MATCHING_ENABLED,
) {
  const direct = book.bestPrices[outcome === "yes" ? 1 : 3];
  if (!complement) return direct;
  const otherBid = book.bestPrices[outcome === "yes" ? 2 : 0];
  const implied =
    otherBid && otherBid.lt(book.payoutPerContract)
      ? book.payoutPerContract.sub(otherBid)
      : null;
  if (direct && implied) return BN.min(direct, implied);
  return direct ?? implied;
}
/** Best price a seller of `outcome` can get now: the highest direct bid or,
 * with complementary matching, 1 minus the other outcome's lowest ask. */
export function bestSellPrice(
  book: SharedBook,
  outcome: "yes" | "no",
  complement = COMPLEMENTARY_MATCHING_ENABLED,
) {
  const direct = book.bestPrices[outcome === "yes" ? 0 : 2];
  if (!complement) return direct;
  const otherAsk = book.bestPrices[outcome === "yes" ? 3 : 1];
  const implied =
    otherAsk && otherAsk.lt(book.payoutPerContract)
      ? book.payoutPerContract.sub(otherAsk)
      : null;
  if (direct && implied) return BN.max(direct, implied);
  return direct ?? implied;
}
/** Whether a legacy transaction with these instructions fits one packet.
 * The placeholder blockhash has the same encoded size as a real one. */
function fitsPacket(instructions: TransactionInstruction[], owner: PublicKey) {
  const tx = new Transaction().add(...instructions);
  tx.feePayer = owner;
  tx.recentBlockhash = PublicKey.default.toBase58();
  try {
    tx.serialize({ requireAllSignatures: false, verifySignatures: false });
    return true;
  } catch {
    return false;
  }
}
/** Check the book’s increments and order value before moving funds or planning fills. */
export function validateSharedOrder(
  book: SharedBook,
  outcome: Outcome,
  price: BN,
  quantity: BN,
) {
  if (
    price.lten(0) ||
    quantity.lten(0) ||
    price.bitLength() > 64 ||
    quantity.bitLength() > 64
  )
    throw new Error("Enter positive price and quantity");
  if (
    !price.mod(book.priceTick).isZero() ||
    !quantity.mod(book.quantityLot).isZero()
  )
    throw new Error("Price or quantity is outside the market increments");
  const prediction = "prediction" in book.kind;
  if (prediction ? outcome !== "yes" && outcome !== "no" : outcome !== "spot")
    throw new Error("Outcome does not belong to this market type");
  if (prediction && price.gte(book.payoutPerContract))
    throw new Error("Contract price must be below its winning payout");
  const notional = price
    .mul(quantity)
    .div(new BN(10).pow(new BN(book.baseDecimals)));
  if (notional.isZero() || notional.bitLength() > 64)
    throw new Error("Order value is zero or exceeds u64");
}

/** Plans at most three makers atomically, then posts only a noncrossing remainder.
 * On binary books, liquidity on the other outcome's same side also crosses
 * through the complete set: a NO bid at 0.40 sells YES at an effective 0.60.
 * Makers are taken in effective-price order (direct first on ties). `prefix`
 * holds instructions already in the transaction so the packet check is exact.
 * Local copies model removed heads so later instructions use the repaired FIFO.
 * The program rechecks every price, link, balance and cutoff during execution. */
export async function buildSharedTrade(
  p: Program,
  s: SharedSnapshot,
  owner: PublicKey,
  outcome: Outcome,
  side: Side,
  price: BN,
  quantity: BN,
  prefix: TransactionInstruction[] = [],
  complement = COMPLEMENTARY_MATCHING_ENABLED,
  club?: ClubTrading | null,
  fits = (instructions: TransactionInstruction[]) =>
    Promise.resolve(fitsPacket(instructions, owner)),
) {
  if (club?.membersOnly && !club.members.has(owner.toBase58()))
    throw new Error("Only club members can trade in this market");
  validateSharedOrder(s.book, outcome, price, quantity);
  const prediction = "prediction" in s.book.kind;
  // The program refuses the fill if the fee changed since this snapshot.
  const feeBps = s.takerFeeBps;
  const opposite: Side = side === "bid" ? "ask" : "bid";
  const other: Outcome | null =
    prediction && complement ? (outcome === "yes" ? "no" : "yes") : null;
  const payout = s.book.payoutPerContract;
  const orders = s.orders
    .filter((r) => "open" in r.account.status)
    .map((r) => ({ publicKey: r.publicKey, account: { ...r.account } }));
  const levels = s.levels.map((r) => ({
    publicKey: r.publicKey,
    account: { ...r.account },
  }));
  type Level = (typeof levels)[number];
  type Candidate = {
    level: Level;
    makerOutcome: Outcome;
    makerSide: Side;
    complement: boolean;
    effective: BN;
  };
  const live = (r: Level, o: Outcome, sd: Side) =>
    o in r.account.outcome &&
    sd in r.account.side &&
    r.account.orderCount.gtn(0);
  const candidates = (): Candidate[] =>
    [
      ...levels
        .filter((r) => live(r, outcome, opposite))
        .map((level) => ({
          level,
          makerOutcome: outcome,
          makerSide: opposite,
          complement: false,
          effective: level.account.price,
        })),
      ...(other
        ? levels
            .filter((r) => live(r, other, side))
            .map((level) => ({
              level,
              makerOutcome: other,
              makerSide: side,
              complement: true,
              effective: payout.sub(level.account.price),
            }))
        : []),
    ].sort((a, b) => {
      const byPrice =
        side === "bid"
          ? a.effective.cmp(b.effective)
          : b.effective.cmp(a.effective);
      return byPrice || Number(a.complement) - Number(b.complement);
    });
  const crossing = (v: BN) => (side === "bid" ? price.gte(v) : price.lte(v));
  let remaining = quantity.clone(),
    fills = 0,
    packetFull = false;
  const instructions: TransactionInstruction[] = [];
  const t = traderAccounts(s.book, owner);
  while (remaining.gtn(0) && fills < MAX_SHARED_MATCHES) {
    const best = candidates()[0];
    if (!best || !crossing(best.effective)) break;
    const l = best.level;
    const maker = orders.find((r) => r.publicKey.equals(l.account.firstOrder!));
    if (!maker) throw new Error("FIFO head missing; refresh");
    // A complete-set maker is your own order on the other outcome.
    if (maker.account.owner.equals(owner))
      throw new SelfTradeError(side, best.effective, best.complement ? 1 : 0);
    if (departedOrder(club, maker.account))
      throw new Error(
        "A former member's order is first in this queue. Clear departed members' orders, then retry.",
      );
    const fill = BN.min(remaining, maker.account.remainingQuantity),
      full = fill.eq(maker.account.remainingQuantity),
      last = full && l.account.orderCount.eqn(1);
    const m = traderAccounts(s.book, maker.account.owner);
    const removal = {
      nextOrder: full ? maker.account.nextOrder : null,
      worseLevel:
        last && l.account.worsePrice
          ? sharedLevelPda(
              s.key,
              best.makerOutcome,
              best.makerSide,
              l.account.worsePrice,
            )
          : null,
      levelRentRecipient: last ? l.account.rentPayer : null,
    };
    const clubAccounts: Record<string, PublicKey | null> = club
      ? {
          clubMarket: club.clubMarket,
          clubFeeConfig: clubFeeConfigPda(),
          takerMember: membership(club, owner),
          makerMember: membership(club, maker.account.owner),
        }
      : {};
    const ix = best.complement
      ? await (
          club ? p.methods.matchClubComplement : p.methods.matchSharedComplement
        )(variant(outcome), variant(side), price, remaining, feeBps)
          .accountsPartial(
            optionalAccounts({
              taker: owner,
              market: s.book.market,
              book: s.key,
              protocolConfig: deriveProtocolConfigPda(),
              makerOrder: maker.publicKey,
              priceLevel: l.publicKey,
              makerQuote: m.quoteBalance,
              makerPosition: m.position,
              takerQuote: t.quoteBalance,
              takerPosition: t.position,
              mint: s.book.quoteMint,
              assetAuthority: assetAuthorityPda(s.book.quoteMint),
              assetVault: assetVaultPda(s.book.quoteMint),
              marketAuthority: deriveVaultAuthorityPda(s.book.market),
              marketVault: deriveVaultPda(s.book.market, s.book.quoteMint),
              tokenProgram: TOKEN_PROGRAM_ID,
              ...removal,
              ...clubAccounts,
            }),
          )
          .instruction()
      : await (club ? p.methods.matchClubOrder : p.methods.matchSharedOrder)(
          variant(outcome),
          variant(side),
          price,
          remaining,
          feeBps,
        )
          .accountsPartial(
            optionalAccounts({
              taker: owner,
              market: s.book.market,
              book: s.key,
              protocolConfig: deriveProtocolConfigPda(),
              makerOrder: maker.publicKey,
              priceLevel: l.publicKey,
              makerBase: m.baseBalance,
              makerQuote: m.quoteBalance,
              makerPosition: m.position,
              takerBase: t.baseBalance,
              takerQuote: t.quoteBalance,
              takerPosition: t.position,
              ...removal,
              ...clubAccounts,
            }),
          )
          .instruction();
    if (!(await fits([...prefix, ...instructions, ix]))) {
      packetFull = true;
      break;
    }
    instructions.push(ix);
    remaining = remaining.sub(fill);
    fills++;
    maker.account.remainingQuantity = maker.account.remainingQuantity.sub(fill);
    if (full) {
      l.account.orderCount = l.account.orderCount.subn(1);
      l.account.firstOrder = maker.account.nextOrder;
      const next = orders.find((r) =>
        maker.account.nextOrder?.equals(r.publicKey),
      );
      if (next) next.account.previousOrder = null;
    }
    if (last) {
      const next = levels.find(
        (r) =>
          l.account.worsePrice?.eq(r.account.price) &&
          best.makerOutcome in r.account.outcome &&
          best.makerSide in r.account.side,
      );
      if (next) next.account.betterPrice = null;
    }
  }
  // Direct or complementary liquidity that still crosses forbids a resting
  // remainder; the program rejects both kinds of crossed placement.
  const blocked =
    remaining.gtn(0) &&
    (packetFull || candidates().some((c) => crossing(c.effective)));
  // A sub-atom-value remainder cannot rest. Keep it free rather than rolling
  // back valid earlier fills with a zero-notional placement instruction.
  const dust =
    remaining.gtn(0) &&
    price
      .mul(remaining)
      .div(new BN(10).pow(new BN(s.book.baseDecimals)))
      .isZero();
  let unposted = false;
  if (remaining.gtn(0) && !blocked && !dust) {
    const same = levels.filter((r) => live(r, outcome, side));
    const existing = same.find((r) => r.account.price.eq(price));
    const sorted = [...same.map((r) => r.account.price), price].sort((a, b) =>
        side === "bid" ? b.cmp(a) : a.cmp(b),
      ),
      at = sorted.findIndex((v) => v.eq(price));
    const ix = await (
      club ? p.methods.placeClubOrder : p.methods.placeSharedOrder
    )(variant(outcome), variant(side), price, remaining, s.book.nextOrderId)
      .accountsPartial(
        optionalAccounts({
          owner,
          market: s.book.market,
          book: s.key,
          ...traderAccounts(s.book, owner),
          order: sharedOrderPda(s.key, s.book.nextOrderId),
          priceLevel: sharedLevelPda(s.key, outcome, side, price),
          tail: existing?.account.lastOrder ?? null,
          betterLevel:
            !existing && at > 0
              ? sharedLevelPda(s.key, outcome, side, sorted[at - 1])
              : null,
          worseLevel:
            !existing && at < sorted.length - 1
              ? sharedLevelPda(s.key, outcome, side, sorted[at + 1])
              : null,
          systemProgram: SystemProgram.programId,
          ...(club
            ? { clubMarket: club.clubMarket, member: membership(club, owner) }
            : {}),
        }),
      )
      .instruction();
    if (await fits([...prefix, ...instructions, ix]))
      instructions.push(ix);
    else unposted = true;
  }
  return {
    instructions,
    remaining: blocked || dust || unposted ? remaining : new BN(0),
    fills,
    stopReason:
      packetFull || unposted
        ? "packet-limit"
        : blocked
          ? "maker-limit"
          : dust
            ? "zero-notional"
            : null,
  };
}

/** Reject oversized legacy packets before asking the wallet to sign.
 * The placeholder blockhash has the same encoded size as the real recent blockhash. */
export function assertSharedTransactionFits(tx: Transaction, owner: PublicKey) {
  tx.feePayer = owner;
  tx.recentBlockhash = PublicKey.default.toBase58();
  try {
    tx.serialize({ requireAllSignatures: false, verifySignatures: false });
  } catch {
    throw new Error(
      "This batch exceeds the transaction packet limit. Initialize the asset balances first, or submit a smaller quantity to match fewer makers.",
    );
  }
}
