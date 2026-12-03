// Callout terms, states and plans with the real planner and Anchor encoder.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { loadTypeScript } from "./support/typescript.mjs";
const require = createRequire(import.meta.url),
  { BN, Program } = require("@anchor-lang/core"),
  { Connection, PublicKey } = require("@solana/web3.js");
const idl = JSON.parse(
  readFileSync(new URL("../idl/outcomia.json", import.meta.url), "utf8"),
);
const c = loadTypeScript(new URL("../lib/callouts.ts", import.meta.url));
const s = loadTypeScript(new URL("../lib/shared.ts", import.meta.url));
const p = new Program(idl, {
  connection: new Connection("http://127.0.0.1:8899"),
});
const key = (n) => new PublicKey(Buffer.alloc(32, n));
const bn = (n) => new BN(String(n));
const caller = key(1),
  friend = key(2),
  stranger = key(9),
  market = key(3),
  quote = key(5);
const name = (ix) => p.coder.instruction.decode(ix.data).name;

function book() {
  return {
    key: s.sharedBookPda(market),
    book: {
      market,
      authority: caller,
      kind: { prediction: {} },
      baseMint: PublicKey.default,
      quoteMint: quote,
      baseDecimals: 0,
      quoteDecimals: 6,
      priceTick: bn(10_000),
      quantityLot: bn(1),
      payoutPerContract: bn(1_000_000),
      bestPrices: [null, null, null, null],
      nextOrderId: bn(50),
      openOrderCount: bn(0),
      accruedQuoteFees: bn(0),
    },
    orders: [],
    levels: [],
    takerFeeBps: 25,
  };
}
/** Appends a resting order at the back of its price queue. */
function rest(f, id, outcome, price, quantity, owner = caller, side = "bid") {
  const orderKey = s.sharedOrderPda(f.key, bn(id)),
    levelKey = s.sharedLevelPda(f.key, outcome, side, bn(price));
  let level = f.levels.find((r) => r.publicKey.equals(levelKey));
  if (!level) {
    level = {
      publicKey: levelKey,
      account: {
        book: f.key,
        market,
        outcome: s.variant(outcome),
        side: s.variant(side),
        price: bn(price),
        betterPrice: null,
        worsePrice: null,
        firstOrder: null,
        lastOrder: null,
        orderCount: bn(0),
        totalRemainingQuantity: bn(0),
        rentPayer: owner,
      },
    };
    f.levels.push(level);
  }
  const previous = level.account.lastOrder;
  if (previous)
    f.orders.find((r) => r.publicKey.equals(previous)).account.nextOrder =
      orderKey;
  const order = {
    owner,
    market,
    book: f.key,
    orderId: bn(id),
    outcome: s.variant(outcome),
    side: s.variant(side),
    price: bn(price),
    priceLevel: levelKey,
    previousOrder: previous,
    nextOrder: null,
    quantity: bn(quantity),
    remainingQuantity: bn(quantity),
    lockedCollateral: bn(price * quantity),
    status: { open: {} },
  };
  f.orders.push({ publicKey: orderKey, account: order });
  level.account.firstOrder ??= orderKey;
  level.account.lastOrder = orderKey;
  level.account.orderCount = level.account.orderCount.addn(1);
  level.account.totalRemainingQuantity =
    level.account.totalRemainingQuantity.addn(quantity);
  const same = f.levels
    .filter((r) => outcome in r.account.outcome && side in r.account.side)
    .sort((a, b) => b.account.price.cmp(a.account.price));
  same.forEach((r, i) => {
    r.account.betterPrice = same[i - 1]?.account.price ?? null;
    r.account.worsePrice = same[i + 1]?.account.price ?? null;
  });
  return { address: orderKey, order, book: f.book };
}

test("terms: YES at 60¢ for 10 means the friend pays 40¢ each to win $10", () => {
  const f = book();
  const { order } = rest(f, 50, "yes", 600_000, 10);
  const t = c.calloutTerms(order, f.book, 10);
  assert.equal(t.callerOutcome, "yes");
  assert.equal(t.takerOutcome, "no");
  assert.equal(t.callerStake.toString(), "6000000");
  assert.equal(t.takerCost.toString(), "4000000");
  assert.equal(t.payout.toString(), "10000000");
  // 0.1% of $4.00, rounded up as the program does.
  assert.equal(t.takerFee.toString(), "4000");
  assert.equal(c.calloutTerms(order, f.book, 0).takerFee.toString(), "0");
  const odd = { ...order, remainingQuantity: bn(1), price: bn(999_999) };
  assert.equal(c.calloutTerms(odd, f.book, 10).takerFee.toString(), "1");
});

test("terms follow the part that is still open", () => {
  const f = book();
  const { order } = rest(f, 50, "no", 250_000, 8);
  order.remainingQuantity = bn(3);
  const t = c.calloutTerms(order, f.book, 0);
  assert.equal(t.takerOutcome, "yes");
  assert.equal(t.takerCost.toString(), String(750_000 * 3));
});

test("states", () => {
  const order = (status, remaining = 10) => ({
    status: { [status]: {} },
    quantity: bn(10),
    remainingQuantity: bn(remaining),
  });
  const live = { status: { open: {} }, closeTs: bn(2000), finalOutcome: null };
  assert.equal(c.calloutState(order("open"), live, 1000), "open");
  assert.equal(c.calloutState(order("open", 4), live, 1000), "partly");
  assert.equal(c.calloutState(order("filled", 0), live, 1000), "taken");
  assert.equal(c.calloutState(order("canceled"), live, 1000), "withdrawn");
  assert.equal(c.calloutState(order("canceled", 4), live, 1000), "taken");
  assert.equal(c.calloutState(order("open"), live, 2000), "closed");
  const frozen = { ...live, status: { frozen: {} } };
  assert.equal(c.calloutState(order("open"), frozen, 1000), "closed");
  const resolved = {
    status: { resolved: {} },
    closeTs: bn(2000),
    finalOutcome: { no: {} },
  };
  assert.equal(c.calloutState(order("filled", 0), resolved, 3000), "resolved");
});

test("order IDs and links", () => {
  assert.equal(c.parseOrderId("50").toString(), "50");
  for (const bad of ["", "-1", "1.5", "0x10", "18446744073709551616", "a"])
    assert.equal(c.parseOrderId(bad), null, bad);
  assert.equal(c.calloutPath(market, bn(50)), `/c/${market.toBase58()}/50`);
  assert.ok(
    c
      .calloutAddress(market, bn(50))
      .equals(s.sharedOrderPda(s.sharedBookPda(market), bn(50))),
  );
});

test("a callout rests as one buy order and reports its order ID", async () => {
  const f = book();
  const r = await c.planCallout(p, f, caller, "yes", bn(600_000), bn(10), []);
  assert.equal(name(r.instruction), "placeSharedOrder");
  assert.equal(r.orderId.toString(), "50");
  assert.ok(
    r.instruction.keys.some((k) =>
      k.pubkey.equals(s.sharedOrderPda(f.key, bn(50))),
    ),
  );
});

test("a callout that would trade at once is refused", async () => {
  const f = book();
  // A NO buyer at 45¢ makes YES at 60¢ cross: 60 + 45 > 100.
  rest(f, 7, "no", 450_000, 5, stranger);
  await assert.rejects(
    c.planCallout(p, f, caller, "yes", bn(600_000), bn(10), []),
    (e) =>
      e instanceof c.CalloutCrossesError &&
      // Buying YES now costs 55¢ through the NO bid; 54¢ is the highest wait.
      e.now.toString() === "550000" &&
      e.highest.toString() === "540000",
  );
  // Exactly 100¢ between them still crosses; 54¢ rests.
  await assert.rejects(
    c.planCallout(p, f, caller, "yes", bn(550_000), bn(10), []),
    (e) => e instanceof c.CalloutCrossesError,
  );
  const ok = await c.planCallout(p, f, caller, "yes", bn(540_000), bn(10), []);
  assert.equal(name(ok.instruction), "placeSharedOrder");
});

test("taking matches the whole callout in one complementary fill", async () => {
  const f = book();
  const callout = rest(f, 50, "yes", 600_000, 10);
  const ix = await c.planTake(p, f, friend, callout, []);
  assert.equal(name(ix), "matchSharedComplement");
  const args = p.coder.instruction.decode(ix.data).data;
  assert.ok("no" in args.outcome);
  assert.ok("bid" in args.takerSide);
  assert.equal(args.limitPrice.toString(), "400000");
  assert.equal(args.quantity.toString(), "10");
  assert.ok(ix.keys.some((k) => k.pubkey.equals(callout.address)));
});

test("an order ahead of the callout blocks the take", async () => {
  const f = book();
  rest(f, 7, "yes", 600_000, 10, stranger);
  const callout = rest(f, 50, "yes", 600_000, 10);
  await assert.rejects(
    c.planTake(p, f, friend, callout, []),
    (e) => e instanceof c.CalloutNotFirstError,
  );
  // A better price for the friend elsewhere also means another counterparty.
  const g = book();
  rest(g, 7, "yes", 650_000, 10, stranger);
  const later = rest(g, 50, "yes", 600_000, 10);
  await assert.rejects(c.planTake(p, g, friend, later, []), /ahead/);
});

test("own, filled and canceled callouts cannot be taken", async () => {
  const f = book();
  const callout = rest(f, 50, "yes", 600_000, 10);
  await assert.rejects(c.planTake(p, f, caller, callout, []), /your own/);
  for (const status of [{ filled: {} }, { canceled: {} }])
    await assert.rejects(
      c.planTake(
        p,
        f,
        friend,
        {
          ...callout,
          order: { ...callout.order, status },
        },
        [],
      ),
      /no longer open/,
    );
});

test("a partly taken callout is taken for what is left", async () => {
  const f = book();
  const callout = rest(f, 50, "no", 300_000, 10);
  callout.order.remainingQuantity = bn(4);
  const ix = await c.planTake(p, f, friend, callout, []);
  const args = p.coder.instruction.decode(ix.data).data;
  assert.ok("yes" in args.outcome);
  assert.equal(args.limitPrice.toString(), "700000");
  assert.equal(args.quantity.toString(), "4");
});
