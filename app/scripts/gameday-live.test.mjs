import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { loadTypeScript } from "./support/typescript.mjs";
const require = createRequire(import.meta.url);
const { BN } = require("@anchor-lang/core");
const {
  Keypair,
  PublicKey,
  TransactionInstruction,
} = require("@solana/web3.js");
const g = loadTypeScript(new URL("../lib/gameday-live.ts", import.meta.url));

const market = (status, close = 100, proposal = null) => ({
  status: { [status]: {} },
  closeTs: new BN(close),
  proposal,
});

test("a live market trades, pauses, waits for its payout and pays out", () => {
  assert.equal(g.liveState(market("open"), 50), "trading");
  assert.equal(g.liveState(market("open"), 100), "closed");
  assert.equal(g.liveState(market("frozen"), 50), "paused");
  assert.equal(g.liveState(market("frozen"), 100), "closed");
  const proposal = { proposedAt: new BN(40) };
  assert.equal(g.liveState(market("proposed", 100, proposal), 50), "result");
  assert.equal(g.liveState(market("resolved"), 50), "paid");
  assert.equal(g.liveState(market("draft"), 50), "draft");
  // The later of the review delay and the dispute window.
  assert.equal(g.payoutAt(1000, 900, 900), 1900);
  assert.equal(g.payoutAt(1000, 10, 900), 1900);
  assert.equal(g.payoutAt(1000, 900, 60), 1900);
});

const key = () => Keypair.generate().publicKey;
function book(spec) {
  const orders = [],
    levels = [];
  for (const [outcome, side, price, names] of spec) {
    const keys = names.map(key);
    keys.forEach((k, i) =>
      orders.push({
        publicKey: k,
        name: names[i],
        account: { status: { open: {} }, nextOrder: keys[i + 1] ?? null },
      }),
    );
    levels.push({
      publicKey: key(),
      account: {
        outcome: { [outcome]: {} },
        side: { [side]: {} },
        price: new BN(price),
        orderCount: new BN(keys.length),
        firstOrder: keys[0],
      },
    });
  }
  return { orders, levels };
}

test("a paused book empties worst level first and newest order first", () => {
  const { orders, levels } = book([
    ["yes", "bid", 400_000, ["a1", "a2", "a3"]],
    ["yes", "bid", 300_000, ["b1"]],
    ["yes", "ask", 600_000, ["c1", "c2"]],
    ["yes", "ask", 700_000, ["d1"]],
    ["no", "bid", 200_000, ["e1"]],
  ]);
  const names = new Map(orders.map((o) => [o.publicKey.toBase58(), o.name]));
  const plan = g.liveCancelPlan(orders, levels);
  assert.deepEqual(
    Array.from(
      plan,
      (s) => `${names.get(s.order.publicKey.toBase58())}${s.last ? "!" : ""}`,
    ),
    ["e1!", "d1!", "c2", "c1!", "b1!", "a3", "a2", "a1!"],
  );
  // Filled or cancelled orders are already out of the queues.
  orders[0].account.status = { canceled: {} };
  assert.throws(() => g.liveCancelPlan(orders, levels), /refresh/);
});

test("instructions pack into as few transactions as fit, in order", () => {
  const payer = key(),
    program = key(),
    shared = [key(), key(), key()];
  const instructions = Array.from(
    { length: 12 },
    (_, i) =>
      new TransactionInstruction({
        programId: program,
        keys: [...shared, key(), key(), key(), key(), key()].map((pubkey) => ({
          pubkey,
          isSigner: false,
          isWritable: true,
        })),
        data: Buffer.from([i]),
      }),
  );
  const txs = g.packTransactions(instructions, payer);
  assert.ok(txs.length > 1 && txs.length < instructions.length);
  assert.deepEqual(
    Array.from(txs).flatMap((tx) => tx.instructions.map((ix) => ix.data[0])),
    instructions.map((_, i) => i),
  );
  for (const tx of txs) {
    tx.feePayer = payer;
    tx.recentBlockhash = PublicKey.default.toBase58();
    tx.serialize({ requireAllSignatures: false, verifySignatures: false });
  }
});

const feed = await import("./support/live-feed.mjs");

test("only regulation-time goals count", () => {
  const fx = (short, goals, fulltime) => ({
    fixture: { status: { short } },
    goals,
    score: { fulltime },
  });
  assert.deepEqual(feed.regulationScore(fx("2H", { home: 1, away: 0 })), {
    home: 1,
    away: 0,
  });
  assert.deepEqual(
    feed.regulationScore(fx("AET", { home: 2, away: 1 }, { home: 1, away: 1 })),
    { home: 1, away: 1 },
  );
  assert.deepEqual(feed.regulationScore(fx("NS", { home: null, away: null })), {
    home: 0,
    away: 0,
  });
});

test("goals keep the order seen; a taken-back goal drops that team's latest", () => {
  let goals = feed.reconcileGoals([], { home: 1, away: 0 });
  assert.deepEqual(
    goals.map((g) => g.side),
    ["home"],
  );
  goals = feed.reconcileGoals(goals, { home: 1, away: 1 });
  assert.deepEqual(
    goals.map((g) => g.side),
    ["home", "away"],
  );
  // Two goals between polls are ordered by their events' minutes.
  const events = [
    {
      type: "Goal",
      detail: "Normal Goal",
      side: "home",
      time: { elapsed: 10 },
    },
    {
      type: "Goal",
      detail: "Normal Goal",
      side: "away",
      time: { elapsed: 30 },
    },
    {
      type: "Goal",
      detail: "Missed Penalty",
      side: "away",
      time: { elapsed: 40 },
    },
    { type: "Goal", detail: "Penalty", side: "away", time: { elapsed: 61 } },
    {
      type: "Goal",
      detail: "Normal Goal",
      side: "home",
      time: { elapsed: 58 },
    },
  ];
  goals = feed.reconcileGoals(goals, { home: 2, away: 2 }, events);
  assert.deepEqual(
    goals.map((g) => g.side),
    ["home", "away", "home", "away"],
  );
  // VAR takes the second home goal back.
  goals = feed.reconcileGoals(goals, { home: 1, away: 2 }, events);
  assert.deepEqual(
    goals.map((g) => g.side),
    ["home", "away", "away"],
  );
});

test("each market's outcome follows the goals, full time and abandonment", () => {
  const specs = Object.fromEntries(
    feed.slate("Athletic Club", "Real Madrid").map((s) => [s.slug, s]),
  );
  assert.equal(specs["goal-1-home"].name, "Athletic Club score the 1st goal");
  assert.equal(Object.keys(specs).length, 8);
  for (const s of Object.values(specs))
    assert.ok(Buffer.byteLength(s.name) <= 64, s.name);
  const goals = [{ side: "away" }, { side: "away" }];
  const out = (slug, over = false, abandoned = false) =>
    feed.desiredOutcome(specs[slug], goals, over, abandoned);
  assert.equal(out("goal-1-home"), "no");
  assert.equal(out("goal-1-away"), "yes");
  assert.equal(out("goal-2-away"), "yes");
  assert.equal(out("goals-2"), "yes");
  assert.equal(out("goal-3-home"), null);
  assert.equal(out("goals-3"), null);
  assert.equal(out("goal-3-home", true), "no");
  assert.equal(out("goals-3", true), "no");
  assert.equal(out("goals-3", false, true), "invalid");
  assert.equal(out("goal-1-away", false, true), "yes");
});

test("evidence keeps what decides a market and drops the rest", () => {
  const body = {
    get: "fixtures",
    response: [
      {
        fixture: { id: 1 },
        league: {},
        teams: {},
        goals: {},
        score: {},
        events: [],
        lineups: [1],
        statistics: [2],
        players: [3],
      },
    ],
  };
  const view = feed.evidenceView(body);
  assert.deepEqual(Object.keys(view.response[0]), [
    "fixture",
    "league",
    "teams",
    "goals",
    "score",
    "events",
  ]);
  assert.equal(view.get, "fixtures");
});
