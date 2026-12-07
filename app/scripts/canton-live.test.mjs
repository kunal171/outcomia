// GameDay live markets on Canton: live operators, registration, pausing,
// sending back orders, reopening, and settling or correcting results.
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildPlan } from "../lib/canton/commands.ts";
import {
  decodeContracts,
  liveFixture,
  liveOperators,
} from "../lib/canton/model.ts";
import {
  d,
  key,
  terms,
  c,
  policy,
  market,
  book,
  balance,
  disputes,
  snapshot,
  event,
} from "./fixtures/canton.mjs";

const bot = "bot::1",
  stranger = "stranger::2";
const liveTerms = { ...terms, resolutionDelaySeconds: "600" };
const fixture = { fixtureId: "1035023", registeredBy: "alice" };
const desk = c("LiveOperators", "desk", {
  operator: d.operator,
  protocolName: d.namespace,
  liveOperators: [bot],
});
const draft = (extra = {}) =>
  c("BinaryMarket", "market", {
    ...market.data,
    terms: liveTerms,
    access: null,
    disputeWindowSeconds: null,
    live: null,
    ...extra,
  });
const live = (extra = {}) =>
  draft({ live: fixture, disputeWindowSeconds: "900", ...extra });
const evidence = {
  summary: "Goal by Spurs, 23rd minute",
  documentUri: "https://example.com/feed",
  documentSha256: "c".repeat(64),
};
const at = (offset) => new Date(Date.now() + offset).toISOString();
const proposal = (extra = {}) =>
  c("ResolutionProposal", "proposal", {
    key,
    creator: "alice",
    terms: liveTerms,
    proposedBy: bot,
    outcome: "YesWins",
    evidence,
    proposedAt: at(-60_000),
    finalizableAt: at(540_000),
    disputeWindowSeconds: "900",
    disputeEndsAt: at(840_000),
    revision: "0",
    live: fixture,
    ...extra,
  });
const order = (side = "Buy") =>
  c("LimitOrder", "order", {
    key,
    vault: d.vault,
    owner: "carol",
    instrument: terms.collateral,
    factory: "factory",
    outcome: "Yes",
    side,
    price: "0.4",
    quantity: "1",
    orderId: "1",
  });
const carolBalance = {
  ...balance,
  id: "carol-balance",
  data: { ...balance.data, owner: "carol" },
};
const withOrder = {
  ...book,
  data: { ...book.data, orders: [{ order: "order" }] },
};
const view = (...extra) => ({
  ...snapshot,
  contracts: [policy, disputes, desk, ...extra],
});
const plan = (party, contracts, intent, owned = []) =>
  buildPlan(party, view(...contracts), owned, intent);
const command = (p) => p.command.ExerciseCommand;

test("live fixtures and operators decode from the ledger", () => {
  const rows = decodeContracts(
    [live(), proposal(), desk].map((x) => event(x)),
    d,
  );
  assert.deepEqual(liveFixture(rows[0]), fixture);
  assert.deepEqual(liveFixture(rows[1]), fixture);
  assert.deepEqual(liveOperators(rows), [bot]);
  assert.equal(liveFixture(draft()), null);
  assert.throws(
    () =>
      decodeContracts(
        [event(live({ live: { ...fixture, fixtureId: "0" } }))],
        d,
      ),
    /Invalid live fixture/,
  );
  assert.throws(
    () =>
      decodeContracts(
        [
          event({
            ...desk,
            data: { ...desk.data, liveOperators: [bot, bot] },
          }),
        ],
        d,
      ),
    /Invalid live operators/,
  );
});

test("the creator registers a public market as live", () => {
  const p = plan("alice", [draft(), book], {
    action: "liveRegister",
    target: "market",
    values: { fixtureId: " 1035023 " },
  });
  assert.equal(command(p).choice, "Binary_RegisterLive");
  assert.deepEqual(command(p).choiceArgument, {
    protocol: "policy",
    disputes: "disputes",
    fixtureId: "1035023",
  });
  const register = (party, m, fixtureId = "1035023") =>
    plan(party, [m, book], {
      action: "liveRegister",
      target: "market",
      values: { fixtureId },
    });
  assert.throws(() => register("operator", draft()), /Market creator/);
  assert.throws(() => register("alice", live()), /already live/);
  assert.throws(
    () => register("alice", draft({ access: { tag: "Restricted" } })),
    /Only public markets/,
  );
  assert.throws(
    () =>
      register(
        "alice",
        draft({
          factory: {
            operator: d.operator,
            namespace: d.namespace,
            factoryId: "club-1",
          },
        }),
      ),
    /managed through its factory/,
  );
  assert.throws(
    () => register("alice", draft({ status: "Closed" })),
    /draft or open/,
  );
  assert.throws(
    () => register("alice", draft({ terms })),
    /review delay is at most 15 minutes/,
  );
  assert.throws(
    () => register("alice", draft({ disputeWindowSeconds: "1800" })),
    /dispute window is at most 15 minutes/,
  );
  assert.throws(
    () =>
      register(
        "alice",
        draft({
          terms: {
            ...liveTerms,
            fallback: { resolver: "carol", availableAt: at(-1000) },
          },
        }),
      ),
    /fallback resolver has taken over/,
  );
  for (const bad of ["0", "-3", "12a", "", "1".repeat(19)])
    assert.throws(() => register("alice", draft(), bad), /match ID/);
});

test("admins and live operators pause; nobody else can", () => {
  const pause = (party, m = live()) =>
    plan(party, [m, book], { action: "livePause", target: "market" });
  const asAdmin = pause("alice");
  assert.equal(command(asAdmin).choice, "Binary_LivePause");
  assert.deepEqual(command(asAdmin).choiceArgument, {
    actor: "alice",
    authority: { tag: "AsAdmin", value: "policy" },
  });
  const asBot = pause(bot);
  assert.deepEqual(command(asBot).choiceArgument.authority, {
    tag: "AsLiveOperator",
    value: "desk",
  });
  assert.ok(asBot.dependencies.includes("desk"));
  assert.throws(() => pause(stranger), /admin or a live operator/);
  assert.throws(() => pause(bot, draft()), /not a live market/);
  assert.throws(
    () => pause(bot, live({ status: "Paused" })),
    /Only an open market/,
  );
});

test("a paused market reopens through its empty book", () => {
  const resume = (party, m, b = book) =>
    plan(party, [m, b], { action: "liveResume", target: "book" });
  const p = resume(bot, live({ status: "Paused" }));
  assert.equal(command(p).choice, "OrderBook_ResumeLive");
  assert.equal(command(p).contractId, "book");
  assert.equal(command(p).choiceArgument.market, "market");
  assert.ok(p.dependencies.includes("market"));
  assert.throws(
    () => resume(bot, live({ status: "Paused" }), withOrder),
    /Cancel every resting order/,
  );
  assert.throws(() => resume(bot, live()), /Only a paused market/);
  assert.throws(
    () =>
      resume(
        bot,
        live({
          status: "Paused",
          terms: { ...liveTerms, closeAt: "2020-01-01T00:00:00Z" },
        }),
      ),
    /cutoff has passed/,
  );
  assert.throws(
    () => resume(stranger, live({ status: "Paused" })),
    /admin or a live operator/,
  );
});

test("resting orders go back to their owners once trading stops", () => {
  const cancel = (party, record, o = order()) =>
    plan(
      party,
      [record, withOrder],
      { action: "liveCancel", target: "order" },
      [o, carolBalance],
    );
  const p = cancel(bot, live({ status: "Paused" }));
  assert.equal(command(p).choice, "OrderBook_CancelLive");
  assert.equal(command(p).contractId, "book");
  assert.deepEqual(command(p).choiceArgument, {
    actor: bot,
    authority: { tag: "AsLiveOperator", value: "desk" },
    stopped: { tag: "StoppedMarket", value: "market" },
    order: "order",
    balance: "carol-balance",
  });
  assert.equal(p.context, true);
  const sell = cancel(bot, live({ status: "Paused" }), order("Sell"));
  assert.equal(command(sell).choiceArgument.balance, null);
  const settled = cancel("alice", proposal());
  assert.deepEqual(command(settled).choiceArgument.stopped, {
    tag: "StoppedProposal",
    value: "proposal",
  });
  assert.throws(() => cancel(bot, live()), /pause the market first/);
  assert.throws(
    () => cancel(bot, draft({ status: "Closed" })),
    /not a live market/,
  );
  assert.throws(
    () => cancel(stranger, live({ status: "Paused" })),
    /admin or a live operator/,
  );
  assert.throws(
    () =>
      plan(
        bot,
        [live({ status: "Paused" }), proposal(), withOrder],
        { action: "liveCancel", target: "order" },
        [order(), carolBalance],
      ),
    /Market record is stale/,
  );
  assert.throws(
    () =>
      plan(
        bot,
        [live({ status: "Paused" }), book],
        {
          action: "liveCancel",
          target: "order",
        },
        [order(), carolBalance],
      ),
    /no longer open/,
  );
});

test("live operators settle a result before the close and correct it", () => {
  const settle = (party, m) =>
    plan(party, [m, book], {
      action: "liveSettle",
      target: "market",
      values: { outcome: "YesWins", evidence },
    });
  const p = settle(bot, live({ status: "Paused" }));
  assert.equal(command(p).choice, "Binary_SettleLive");
  assert.deepEqual(command(p).choiceArgument, {
    actor: bot,
    authority: { tag: "AsLiveOperator", value: "desk" },
    disputes: "disputes",
    outcome: "YesWins",
    evidence,
  });
  assert.equal(command(settle(bot, live())).choice, "Binary_SettleLive");
  assert.throws(
    () => settle(bot, live({ status: "Draft", openedAt: null })),
    /previously opened/,
  );
  assert.throws(
    () =>
      settle(
        bot,
        live({
          terms: {
            ...liveTerms,
            fallback: { resolver: "carol", availableAt: at(-1000) },
          },
        }),
      ),
    /fallback resolver has taken over/,
  );
  assert.throws(() => settle(bot, draft()), /not a live market/);
  const correct = (party, pr) =>
    plan(party, [pr, book], {
      action: "liveCorrect",
      target: "proposal",
      values: { outcome: "Invalid", evidence },
    });
  const fix = correct("alice", proposal());
  assert.equal(command(fix).choice, "ResolutionProposal_LiveCorrect");
  assert.deepEqual(command(fix).choiceArgument, {
    actor: "alice",
    authority: { tag: "AsAdmin", value: "policy" },
    replacementOutcome: "Invalid",
    replacementEvidence: evidence,
  });
  assert.throws(
    () => correct(bot, proposal({ finalizableAt: at(-1) })),
    /Correction window is closed/,
  );
  assert.throws(
    () => correct(bot, proposal({ live: null })),
    /not a live market/,
  );
});

test("admins add and remove live operators", () => {
  const change = (party, action, wallet) =>
    plan(party, [], { action, target: "desk", values: { wallet } });
  const add = change("alice", "liveOperatorAdd", "feed::9");
  assert.equal(command(add).choice, "LiveOperators_Add");
  assert.deepEqual(command(add).choiceArgument, {
    admin: "alice",
    roles: "policy",
    party: "feed::9",
  });
  const remove = change("alice", "liveOperatorRemove", bot);
  assert.equal(command(remove).choice, "LiveOperators_Remove");
  assert.throws(
    () => change("alice", "liveOperatorAdd", bot),
    /already a live operator/,
  );
  assert.throws(
    () => change("alice", "liveOperatorRemove", "feed::9"),
    /not a live operator/,
  );
  assert.throws(
    () => change(bot, "liveOperatorAdd", "feed::9"),
    /Active administrator required/,
  );
  assert.throws(
    () => change("alice", "liveOperatorAdd", "not a party"),
    /valid Canton party/,
  );
});
