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

test("a match page lists trading markets first and settled ones last", () => {
  const states = ["paid", "result", "closed", "trading", "paused", "draft"];
  assert.deepEqual([...states].sort(g.liveOrder), [
    "trading",
    "paused",
    "draft",
    "closed",
    "result",
    "paid",
  ]);
  assert.deepEqual(states.filter(g.isSettled), ["paid", "result"]);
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
  const goalSpec = (n, side) => ({ kind: "goal", n, side });
  const totals = (n) => ({ kind: "goals", n });
  const goals = [{ side: "away" }, { side: "away" }];
  const out = (spec, over = false, abandoned = false) =>
    feed.desiredOutcome(spec, goals, over, abandoned);
  assert.equal(out(goalSpec(1, "home")), "no");
  assert.equal(out(goalSpec(1, "away")), "yes");
  assert.equal(out(goalSpec(2, "away")), "yes");
  assert.equal(out(totals(2)), "yes");
  assert.equal(out(goalSpec(3, "home")), null);
  assert.equal(out(totals(3)), null);
  assert.equal(out(goalSpec(3, "home"), true), "no");
  assert.equal(out(totals(3), true), "no");
  assert.equal(out(totals(3), false, true), "invalid");
  assert.equal(out(goalSpec(1, "away"), false, true), "yes");
});

test("a decided market stays paused until its result is sent", () => {
  const row = (slug, state) => ({ spec: { slug }, state });
  const rows = [
    row("goal-1-home", "paused"),
    row("goal-1-away", "paused"),
    row("goal-2-home-1-0", "paused"),
    row("goal-2-away-1-0", "trading"),
    row("goal-3-home-1-1", "paused"),
  ];
  const pausedByBot = ["goal-1-home", "goal-1-away", "goal-2-home-1-0"];
  // The first goal decided goal-1-*, but its evidence upload failed.
  const decided = new Set(["goal-1-home", "goal-1-away"]);
  assert.deepEqual(
    feed.reopenable(rows, pausedByBot, decided).map((r) => r.spec.slug),
    ["goal-2-home-1-0"],
  );
  assert.deepEqual(feed.reopenable(rows, pausedByBot, new Set()).length, 3);
});

test("the next-goal pair is named from the score", () => {
  const names = (h, a, minute) =>
    feed
      .nextGoal("Tottenham Hotspur", "Arsenal", { home: h, away: a }, minute)
      .map((s) => [s.slug, s.name]);
  assert.deepEqual(names(0, 0), [
    ["goal-1-home", "Tottenham Hotspur score first"],
    ["goal-1-away", "Arsenal score first"],
  ]);
  assert.deepEqual(names(0, 1), [
    ["goal-2-home-0-1", "Tottenham Hotspur equalise from 0-1"],
    ["goal-2-away-0-1", "Arsenal make it 0-2"],
  ]);
  assert.deepEqual(names(1, 1), [
    ["goal-3-home-1-1", "Tottenham Hotspur take the lead from 1-1"],
    ["goal-3-away-1-1", "Arsenal take the lead from 1-1"],
  ]);
  assert.deepEqual(names(0, 2), [
    ["goal-3-home-0-2", "Tottenham Hotspur pull one back from 0-2"],
    ["goal-3-away-0-2", "Arsenal make it 0-3"],
  ]);
  const [home] = feed.nextGoal("A", "B", { home: 2, away: 1 }, 30);
  assert.match(home.question, /next goal of A v B at 2-1/);
  assert.match(home.yes, /next goal after 2-1 .* making it 3-1/);
  assert.match(home.no, /regulation time ends at 2-1/);
  // The fair price falls as the minutes run out, never below 3 cents.
  const price = (minute) =>
    feed.nextGoal("A", "B", { home: 0, away: 0 }, minute)[0].p;
  assert.ok(price(0) > 0.45 && price(0) < 0.5);
  assert.ok(price(60) < price(0));
  assert.equal(price(95), 0.03);
  for (const h of [0, 3, 9])
    for (const s of feed.nextGoal(
      "Brighton & Hove Albion",
      "Nottingham Forest",
      { home: h, away: 9 },
      0,
    ))
      assert.ok(Buffer.byteLength(s.name) <= 64, s.name);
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

test("an ESPN match reads like an API-Football fixture", () => {
  const side = (homeAway, id, name, score) => ({
    homeAway,
    score: String(score),
    team: { id: String(id), displayName: name },
  });
  const event = (type, team, clock, period, scoringPlay = false) => ({
    type: { type },
    team: team ? { id: String(team) } : undefined,
    clock: { displayValue: clock },
    period: { number: period },
    scoringPlay,
  });
  const summary = (status, home, away, keyEvents) => ({
    header: {
      id: "401879209",
      league: { name: "English Premier League" },
      competitions: [
        {
          date: "2026-12-06T16:30Z",
          status: { displayClock: "95'", type: status },
          competitors: [
            side("home", 367, "Tottenham Hotspur", home),
            side("away", 359, "Arsenal", away),
          ],
        },
      ],
    },
    keyEvents,
  });
  const second = { name: "STATUS_SECOND_HALF", state: "in" };
  const fx = feed.fromEspn(
    summary(second, 1, 1, [
      event("yellow-card", 367, "10'", 1),
      event("goal---header", 359, "45'+2'", 1, true),
      event("penalty---scored", 367, "60'", 2, true),
      event("red-card", 359, "70'", 2),
      event("var---goal-disallowed", 367, "75'", 2),
    ]),
  ).response[0];
  assert.equal(fx.fixture.id, 401879209);
  assert.equal(fx.fixture.status.short, "2H");
  assert.equal(fx.fixture.status.elapsed, 95);
  assert.deepEqual(fx.teams.home, { id: 367, name: "Tottenham Hotspur" });
  assert.deepEqual(fx.goals, { home: 1, away: 1 });
  assert.deepEqual(
    fx.events.map((e) => [e.type, e.detail, e.team.id, e.time.elapsed]),
    [
      ["Goal", "Normal Goal", 359, 45],
      ["Goal", "Penalty", 367, 60],
      ["Card", "Red Card", 359, 70],
      ["Var", "VAR", 367, 75],
    ],
  );
  assert.deepEqual(feed.regulationScore(fx), { home: 1, away: 1 });
  // In extra time only the goals of the two halves count.
  const et = feed.fromEspn(
    summary({ name: "STATUS_FINAL_AET", state: "post" }, 2, 1, [
      event("goal", 359, "30'", 1, true),
      event("goal", 367, "80'", 2, true),
      event("goal", 367, "105'", 3, true),
    ]),
  ).response[0];
  assert.equal(et.fixture.status.short, "AET");
  assert.deepEqual(feed.regulationScore(et), { home: 1, away: 1 });
  // Unknown statuses fall back on the match state.
  const done = feed.fromEspn(
    summary({ name: "STATUS_SOMETHING", state: "post" }, 0, 0, []),
  ).response[0];
  assert.equal(done.fixture.status.short, "FT");
});
