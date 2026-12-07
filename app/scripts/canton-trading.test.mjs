import { test } from "node:test";
import assert from "node:assert/strict";
import { buildPlan } from "../lib/canton/commands.ts";
import {
  decodeContracts,
  impliedQuotes,
  orderQuote,
  marketKey,
  obj,
  templateId,
} from "../lib/canton/model.ts";
import {
  catalog,
  catalogCache,
  readJson,
  registryContext,
  deployment,
  CATALOG_MAX_PAGES,
} from "../lib/canton/server.ts";
import { selectInputs } from "../lib/canton/holdings.ts";
import { executeWallet } from "../lib/canton/wallet-flow.ts";
import {
  d,
  instrument,
  key,
  terms,
  c,
  policy,
  market,
  book,
  balance,
  position,
  admission,
  roots,
  disputes,
  snapshot,
  owned,
  event,
} from "./fixtures/canton.mjs";

test("buy command binds owner, exact fee quote and current IDs without numeric conversion", () => {
  const p = buildPlan("alice", snapshot, owned, {
    action: "buy",
    target: "book",
    values: { price: "0.60", quantity: "5", outcome: "Yes" },
  });
  assert.equal(p.command.ExerciseCommand.choice, "OrderBook_PlaceBuy");
  assert.deepEqual(p.command.ExerciseCommand.choiceArgument.expectedFeeTerms, {
    takerFeeBps: "25",
    assetDecimals: "6",
  });
  assert.equal(p.command.ExerciseCommand.choiceArgument.owner, "alice");
  assert.equal(p.command.ExerciseCommand.choiceArgument.feePolicy, "policy");
  assert.equal(orderQuote("0.60", "5", "0.01", "1", "25", "6").debit, "3.0075");
});
test("rejects fee-underfunded, wrong-owner, off-tick/off-lot and unsafe price input", () => {
  assert.throws(() =>
    buildPlan("bob", snapshot, owned, {
      action: "withdraw",
      target: "balance",
      values: { amount: "1" },
    }),
  );
  assert.throws(() =>
    buildPlan("alice", snapshot, owned, {
      action: "buy",
      target: "book",
      values: { price: "0.5", quantity: "10" },
    }),
  );
  for (const [p, q, t, l] of [
    ["0.405", "1", "0.01", "1"],
    ["0.4", "3", "0.01", "2"],
    ["1", "1", "0.01", "1"],
  ])
    assert.throws(() => orderQuote(p, q, t, l, "25", "6"));
});
test("large quantities preserve exact decimal strings", () => {
  assert.equal(
    orderQuote("0.5", "9007199254740993", "0.01", "1", "0", "6").gross,
    "4503599627370496.5",
  );
});
test("cancellation needs an indexed owned order but no active market", () => {
  const order = c("LimitOrder", "order", {
    key,
    owner: "alice",
    instrument,
    factory: "factory",
    side: "Buy",
    price: "0.4",
    quantity: "1",
  });
  const b = { ...book, data: { ...book.data, orders: [{ order: "order" }] } };
  const p = buildPlan(
    "alice",
    { ...snapshot, contracts: [policy, b] },
    [...owned, order],
    { action: "cancel", target: "order" },
  );
  assert.equal(p.command.ExerciseCommand.choiceArgument.balance, "balance");
});
test("claim batch is bounded and pinned to one owner and market", () => {
  const reserve = c("SettledReserve", "settled", {
    key,
    vault: d.vault,
    terms,
    factory: "factory",
    outcome: "YesWins",
  });
  const p = buildPlan(
    "alice",
    { ...snapshot, contracts: [...snapshot.contracts, reserve] },
    owned,
    { action: "redeem", target: "settled" },
  );
  assert.deepEqual(p.command.ExerciseCommand.choiceArgument.positions, [
    "position",
  ]);
});
test("operator choices cannot be requested by ordinary wallet", () => {
  assert.throws(() =>
    buildPlan("alice", snapshot, owned, {
      action: "withdrawFees",
      target: "book",
      values: { amount: "1" },
    }),
  );
  assert.throws(() =>
    buildPlan("alice", snapshot, owned, {
      action: "setFee",
      target: "policy",
      values: { amount: "25" },
    }),
  );
});
test("malformed ACS is an error and foreign package/namespace are not shown", () => {
  assert.throws(() => decodeContracts({}, d));
  assert.throws(() => decodeContracts([{}], d));
  const bad = c("AssetBalance", "foreign", {
    ...balance.data,
    protocolName: "other",
  });
  assert.deepEqual(decodeContracts([event(bad)], d), []);
  assert.equal(
    decodeContracts([event(admission)], d)[0].kind,
    "AssetAdmission",
  );
});
test("private wallet holdings reject locks, foreign ownership and wrong instruments", () => {
  const holding = (id, owner, lock, asset = instrument) => ({
    contractEntry: {
      JsActiveContract: {
        createdEvent: {
          contractId: id,
          templateId: "registry:Holding:Holding",
          createdEventBlob: "YmxvYg==",
          interfaceViews: [
            {
              interfaceId: "hash:Splice.Api.Token.HoldingV2:Holding",
              viewValue: {
                account: { owner, provider: null, id: "" },
                instrumentId: asset,
                amount: "3.25",
                lock,
              },
            },
          ],
        },
      },
    },
  });
  const selected = selectInputs(
    [
      holding("a", "bob", null),
      holding("b", "alice", {}),
      holding("c", "alice", null, { admin: "other", id: "USD" }),
      holding("d", "alice", null),
    ],
    "alice",
    instrument,
    "2",
  );
  assert.deepEqual(selected.inputs, ["d"]);
  assert.throws(() =>
    selectInputs([holding("b", "alice", {})], "alice", instrument, "1"),
  );
});
const env = {
  CANTON_PACKAGE_ID: d.packageId,
  CANTON_OPERATOR_PARTY: d.operator,
  CANTON_VAULT_PARTY: d.vault,
  CANTON_PROTOCOL_NAME: d.namespace,
  CANTON_SYNCHRONIZER_ID: d.synchronizerId,
  CANTON_JSON_API_URL: "https://ledger.example",
  CANTON_CATALOG_TOKEN: "test-secret",
  NEXT_PUBLIC_CANTON_NETWORK_ID: d.network,
  CANTON_TRADING_ENABLED: "true",
  CANTON_REGISTRY_CONTEXT_URL: "https://registry.example/context",
};
test("unconfigured deployment fails closed without a network request", async () => {
  assert.equal(deployment({}), null);
  assert.equal(
    await catalog({}, () => {
      throw Error("must not fetch");
    }),
    null,
  );
});
test("public catalog queries a fixed operator and redacts private contracts", async () => {
  const calls = [];
  const out = await catalog(env, async (url, init) => {
    calls.push([String(url), init]);
    return Response.json(
      String(url).endsWith("ledger-end")
        ? { offset: "100" }
        : {
            activeContracts: [...snapshot.contracts, balance, position].map(
              event,
            ),
          },
    );
  });
  assert.ok(out);
  assert.ok(
    !out.contracts.some((c) =>
      ["AssetBalance", "PositionLot", "LimitOrder"].includes(c.kind),
    ),
  );
  assert.ok(!JSON.stringify(out).includes("test-secret"));
  const body = JSON.parse(calls[1][1].body);
  assert.deepEqual(Object.keys(body.eventFormat.filtersByParty), ["operator"]);
});
test("context adapter binds party, network and instrument without signing", async () => {
  const req = {
    party: "alice",
    action: "deposit",
    instrument,
    contractIds: ["balance"],
    command: {
      ExerciseCommand: {
        templateId: balance.templateId,
        contractId: "balance",
        choice: "AssetBalance_Deposit",
        choiceArgument: { owner: "alice" },
      },
    },
  };
  const good = {
    party: "alice",
    network: d.network,
    instrument: { id: "USD", admin: "issuer" },
    extraArgs: { context: { values: [] }, meta: { values: {} } },
    disclosedContracts: [],
  };
  assert.equal(
    (await registryContext(env, req, async () => Response.json(good))).party,
    "alice",
  );
  await assert.rejects(() =>
    registryContext(env, req, async () =>
      Response.json({ ...good, network: "canton:mainnet" }),
    ),
  );
});
const session = {
  chain: "canton",
  wallet: "loop",
  partyId: "alice",
  networkId: d.network,
};
const command = buildPlan("alice", snapshot, owned, {
  action: "buy",
  target: "book",
  values: { price: "0.6", quantity: "1" },
}).command;
test("wallet submission pins actAs/readAs and accepts only matching executed receipt", async () => {
  let sent;
  const id = await executeWallet(
    session,
    d,
    command,
    [],
    async () => session,
    async (request) => {
      sent = request;
      return {
        tx: {
          status: "executed",
          commandId: request.commandId,
          payload: { updateId: "update-1" },
        },
      };
    },
  );
  assert.equal(id, "update-1");
  assert.deepEqual(sent.actAs, ["alice"]);
  assert.deepEqual(sent.readAs, ["alice"]);
});
test("wallet switch during approval rejects the old confirmation", async () => {
  let reads = 0;
  await assert.rejects(
    () =>
      executeWallet(
        session,
        d,
        command,
        [],
        async () => (++reads === 1 ? session : { ...session, partyId: "bob" }),
        async (request) => ({
          tx: {
            status: "executed",
            commandId: request.commandId,
            payload: { updateId: "update" },
          },
        }),
      ),
    /Wallet changed/,
  );
});
test("unconfirmed/mismatched receipts and disabled deployments never become success", async () => {
  await assert.rejects(() =>
    executeWallet(
      session,
      d,
      command,
      [],
      async () => session,
      async () => ({
        tx: {
          status: "executed",
          commandId: "wrong",
          payload: { updateId: "update" },
        },
      }),
    ),
  );
  await assert.rejects(() =>
    executeWallet(
      session,
      { ...d, trading: false },
      command,
      [],
      async () => session,
      async () => {
        throw Error("must not submit");
      },
    ),
  );
});

test("creator setup, funding and complete-set commands bind current roots", () => {
  const reserve = c("MarketReserve", "reserve", {
    key,
    vault: d.vault,
    creator: "alice",
    terms,
    factory: "factory",
    assetDecimals: "6",
  });
  const view = { ...snapshot, contracts: [...snapshot.contracts, reserve] };
  const cases = [
    ["enroll", "admission", {}, "VaultAuthority_OpenBalance"],
    ["deposit", "balance", { amount: "1.25" }, "AssetBalance_Deposit"],
    ["withdraw", "balance", { amount: "1.25" }, "AssetBalance_Withdraw"],
    ["split", "reserve", { quantity: "2" }, "MarketReserve_Split"],
    ["merge", "reserve", { quantity: "2" }, "MarketReserve_Merge"],
    [
      "sell",
      "book",
      { price: "0.4", quantity: "2", outcome: "No" },
      "OrderBook_PlaceSell",
    ],
    ["create", "policy", { terms }, "Protocol_CreateBinary"],
    ["reserve", "market", {}, "PositionRegistry_CreateReserve"],
    ["book", "market", {}, "OrderRegistry_CreateBook"],
    ["open", "market", {}, "Binary_Open"],
    ["close", "market", { reason: "Admin closed" }, "Binary_Close"],
    ["cancelDraft", "market", {}, "Binary_CancelDraft"],
  ];
  for (const [action, target, values, choice] of cases) {
    const plan = buildPlan("alice", view, owned, { action, target, values });
    assert.equal(plan.command.ExerciseCommand.choice, choice);
    assert.ok(
      plan.dependencies.includes(plan.command.ExerciseCommand.contractId),
    );
  }
});

test("resolution commands preserve evidence, roles, deadlines and final binding", () => {
  const past = { ...terms, closeAt: "2020-01-01T00:00:00Z" };
  const closed = {
    ...market,
    data: { ...market.data, terms: past, status: "Closed" },
  };
  const pending = c("ResolutionProposal", "proposal", {
    key,
    creator: "alice",
    terms: past,
    proposedAt: "2098-12-31T23:00:00Z",
    finalizableAt: "2099-01-01T00:00:00Z",
    disputeEndsAt: "2099-01-01T00:00:00Z",
  });
  const evidence = {
    summary: "Official result",
    documentUri: "https://example.com/evidence",
    documentSha256: "b".repeat(64),
  };
  const view = { ...snapshot, contracts: [policy, closed, pending, disputes] };
  for (const [action, target] of [
    ["propose", "market"],
    ["correct", "proposal"],
  ]) {
    const plan = buildPlan("alice", view, owned, {
      action,
      target,
      values: { outcome: "YesWins", evidence },
    });
    assert.deepEqual(
      plan.command.ExerciseCommand.choiceArgument[
        action === "correct" ? "replacementEvidence" : "evidence"
      ],
      evidence,
    );
  }
  assert.throws(
    () =>
      buildPlan("operator", view, [], {
        action: "finalize",
        target: "proposal",
      }),
    /delay/,
  );
  pending.data.finalizableAt = "2020-01-01T01:00:00Z";
  pending.data.disputeEndsAt = "2020-01-01T02:00:00Z";
  assert.equal(
    buildPlan("operator", view, [], { action: "finalize", target: "proposal" })
      .command.ExerciseCommand.choice,
    "ResolutionProposal_Finalize",
  );
  assert.throws(
    () =>
      buildPlan("alice", view, owned, {
        action: "correct",
        target: "proposal",
        values: { outcome: "NoWins", evidence },
      }),
    /closed/,
  );
  const reserve = c("MarketReserve", "reserve", { key, terms: past });
  const final = c("FinalResolution", "final", {
    proposal: { key, terms: past, creator: "alice" },
  });
  const binding = buildPlan(
    "operator",
    { ...view, contracts: [...view.contracts, reserve, final] },
    [],
    { action: "bind", target: "reserve" },
  );
  assert.equal(
    binding.command.ExerciseCommand.choiceArgument.resolution,
    "final",
  );
});

test("operator matching chooses price and FIFO and supplies both owner balances", () => {
  const orders = [
    c("LimitOrder", "bid", {
      key,
      owner: "alice",
      outcome: "Yes",
      side: "Buy",
      price: "0.6",
      quantity: "2",
      orderId: "3",
    }),
    c("LimitOrder", "ask-first", {
      key,
      owner: "bob",
      outcome: "Yes",
      side: "Sell",
      price: "0.4",
      quantity: "1",
      orderId: "1",
    }),
    c("LimitOrder", "ask-second", {
      key,
      owner: "carol",
      outcome: "Yes",
      side: "Sell",
      price: "0.4",
      quantity: "1",
      orderId: "2",
    }),
  ];
  const b = {
    ...book,
    data: { ...book.data, orders: orders.map((o) => ({ order: o.id })) },
  };
  const accounts = [
    balance,
    ...["bob", "carol"].map((owner) =>
      c("AssetBalance", owner + "-balance", { ...balance.data, owner }),
    ),
  ];
  const plan = buildPlan(
    "operator",
    { ...snapshot, contracts: [policy, market, b] },
    [...orders, ...accounts],
    { action: "match", target: "book", values: { outcome: "Yes" } },
  );
  assert.equal(
    plan.command.ExerciseCommand.choiceArgument.buyerBalance,
    "balance",
  );
  assert.equal(
    plan.command.ExerciseCommand.choiceArgument.sellerBalance,
    "bob-balance",
  );
  assert.throws(
    () =>
      buildPlan(
        "operator",
        { ...snapshot, contracts: [policy, market, b] },
        accounts,
        { action: "match", target: "book" },
      ),
    /Incomplete/,
  );
});

test("complementary matching pairs the YES and NO heads of one side", () => {
  const order = (id, owner, outcome, side, price, orderId) =>
    c("LimitOrder", id, {
      key,
      owner,
      outcome,
      side,
      price,
      quantity: "2",
      orderId,
    });
  const orders = [
    order("yes-bid", "alice", "Yes", "Buy", "0.65", "3"),
    order("no-bid-low", "carol", "No", "Buy", "0.3", "1"),
    order("no-bid", "bob", "No", "Buy", "0.4", "2"),
    order("yes-ask", "carol", "Yes", "Sell", "0.7", "4"),
  ];
  const b = {
    ...book,
    data: { ...book.data, orders: orders.map((o) => ({ order: o.id })) },
  };
  const reserve = c("MarketReserve", "reserve", {
    key,
    vault: d.vault,
    creator: "alice",
    terms,
    factory: "factory",
    assetDecimals: "6",
  });
  const accounts = [
    balance,
    ...["bob", "carol"].map((owner) =>
      c("AssetBalance", owner + "-balance", { ...balance.data, owner }),
    ),
  ];
  const view = { ...snapshot, contracts: [policy, market, b, reserve] };
  const plan = buildPlan("operator", view, [...orders, ...accounts], {
    action: "matchComplement",
    target: "book",
    values: { side: "Buy" },
  });
  const args = plan.command.ExerciseCommand.choiceArgument;
  assert.equal(
    plan.command.ExerciseCommand.choice,
    "OrderBook_MatchComplement",
  );
  assert.equal(args.side, "Buy");
  assert.equal(args.reserve, "reserve");
  // Best NO buy is bob's 0.4 (0.65 + 0.4 >= 1), not carol's 0.3.
  assert.equal(args.yesBalance, "balance");
  assert.equal(args.noBalance, "bob-balance");
  assert.ok(plan.dependencies.includes("reserve"));
  // Sells only cross when their prices sum to at most 1; here only a YES sell rests.
  assert.throws(
    () =>
      buildPlan("operator", view, [...orders, ...accounts], {
        action: "matchComplement",
        target: "book",
        values: { side: "Sell" },
      }),
    /No complementary orders/,
  );
  assert.throws(
    () =>
      buildPlan("alice", view, [...orders, ...accounts], {
        action: "matchComplement",
        target: "book",
        values: { side: "Buy" },
      }),
    /Operator wallet required/,
  );
  const low = orders.filter((o) => o.id !== "no-bid");
  assert.throws(
    () =>
      buildPlan(
        "operator",
        {
          ...view,
          contracts: [
            policy,
            market,
            {
              ...b,
              data: { ...b.data, orders: low.map((o) => ({ order: o.id })) },
            },
            reserve,
          ],
        },
        [...low, ...accounts],
        { action: "matchComplement", target: "book", values: { side: "Buy" } },
      ),
    /No complementary orders/,
  );
});

test("implied quotes show the other outcome's same-side orders at 1 minus their price", () => {
  const rows = impliedQuotes([
    {
      market: "m",
      side: "Buy",
      outcome: "No",
      price: "0.4",
      quantity: "5",
      orderId: "1",
    },
    {
      market: "m",
      side: "Sell",
      outcome: "Yes",
      price: "0.45",
      quantity: "3",
      orderId: "2",
    },
  ]);
  assert.deepEqual(
    rows.map((r) => [r.outcome, r.side, r.price, r.quantity, r.via]),
    [
      ["Yes", "Sell", "0.6", "5", "No"],
      ["No", "Buy", "0.55", "3", "Yes"],
    ],
  );
});

test("malformed final outcomes cannot be displayed as refundable invalid results", () => {
  const bad = c("SettledReserve", "bad-final", {
    key,
    vault: d.vault,
    outcome: "Unknown",
  });
  assert.throws(() => decodeContracts([event(bad)], d), /outcome/);
});

test("revocation keeps withdrawal accounts visible while removing new deposits", async () => {
  const { assetRows } = await import("../lib/canton/portfolio.ts");
  const rows = assetRows([], [balance], "alice");
  assert.equal(rows.length, 1);
  assert.equal(rows[0].balance.id, "balance");
  assert.equal(rows[0].admission, undefined);
  assert.deepEqual(assetRows([], [balance], "bob"), []);
  assert.throws(
    () => assetRows([admission, admission], [balance], "alice"),
    /Ambiguous/,
  );
  const plan = buildPlan(
    "alice",
    { ...snapshot, contracts: [policy] },
    [balance],
    { action: "withdraw", target: "balance", values: { amount: "1" } },
  );
  assert.equal(plan.command.ExerciseCommand.choice, "AssetBalance_Withdraw");
});
test("catalog publishes party-free multi-outcome fill history, newest first", async () => {
  const fill = (id, at, plan) =>
    c(id === "set" ? "MultiFullSetFill" : "MultiTradeFill", id, {
      key: { ...key, scope: null },
      vault: d.vault,
      buyer: "alice",
      seller: "bob",
      owners: ["alice", "bob"],
      instrument,
      plan,
      executedAt: at,
      feeAmount: "0",
    });
  const rows = [
    fill("old", "2026-11-20T01:00:00Z", {
      outcome: "1",
      price: "0.4",
      quantity: "2",
    }),
    fill("set", "2026-11-20T03:00:00Z", { side: "Buy", quantity: "5" }),
    fill("new", "2026-11-20T02:00:00Z", {
      outcome: "2",
      price: "0.6",
      quantity: "1",
    }),
  ];
  const out = await catalog(env, async (url) =>
    Response.json(
      String(url).endsWith("ledger-end")
        ? { offset: "100" }
        : { activeContracts: [...snapshot.contracts, ...rows].map(event) },
    ),
  );
  assert.deepEqual(
    out.fills.map((f) => [f.kind, f.outcome ?? f.side, f.quantity]),
    [
      ["set", "Buy", "5"],
      ["trade", "2", "1"],
      ["trade", "1", "2"],
    ],
  );
  assert.ok(!JSON.stringify(out.fills).includes("alice"));
  assert.ok(!out.contracts.some((c) => c.kind.endsWith("Fill")));
});

test("catalog reads every page of one snapshot at a fixed offset", async () => {
  const rows = [...snapshot.contracts].map(event);
  const bodies = [];
  const out = await catalog(env, async (url, init) => {
    if (String(url).endsWith("ledger-end"))
      return Response.json({ offset: 100 });
    assert.ok(String(url).endsWith("/v2/state/active-contracts-page"));
    const body = JSON.parse(init.body);
    bodies.push(body);
    return Response.json(
      body.pageToken
        ? { activeContracts: rows.slice(3), activeAtOffset: 100 }
        : {
            activeContracts: rows.slice(0, 3),
            activeAtOffset: 100,
            nextPageToken: "next",
          },
    );
  });
  assert.equal(bodies.length, 2);
  assert.deepEqual(
    bodies.map((b) => [b.activeAtOffset, b.maxPageSize, b.pageToken]),
    [
      [100, 200, undefined],
      [100, 200, "next"],
    ],
  );
  assert.deepEqual(
    out.contracts.map((c) => c.id).sort(),
    snapshot.contracts.map((c) => c.id).sort(),
  );
});
test("catalog stops after the page limit", async () => {
  let pages = 0;
  await assert.rejects(
    catalog(env, async (url) => {
      if (String(url).endsWith("ledger-end"))
        return Response.json({ offset: 1 });
      pages++;
      return Response.json({ activeContracts: [], nextPageToken: "again" });
    }),
    /too many contracts/,
  );
  assert.equal(pages, CATALOG_MAX_PAGES);
});
test("a JSON body over the limit is refused while it streams", async () => {
  let sent = 0;
  const body = new ReadableStream({
    pull(controller) {
      sent++;
      controller.enqueue(new Uint8Array(64 * 1024).fill(32));
    },
  });
  await assert.rejects(readJson(new Response(body), 1024 * 1024), /too large/);
  assert.ok(sent <= 18, `read ${sent} chunks`);
  await assert.rejects(
    readJson(
      new Response("{}", { headers: { "content-length": "9999999" } }),
      1000,
    ),
    /too large/,
  );
  assert.deepEqual(await readJson(Response.json({ a: 1 }), 100), { a: 1 });
});
test("a book with a missing order hides only its own market", async () => {
  const key2 = { ...key, marketId: "2" };
  const market2 = c("BinaryMarket", "market2", { ...market.data, ...key2 });
  const book2 = c("OrderBook", "book2", {
    ...book.data,
    key: key2,
    orders: [{ order: "gone" }],
  });
  const warn = console.warn;
  const warnings = [];
  console.warn = (m) => warnings.push(m);
  try {
    const out = await catalog(env, async (url) =>
      Response.json(
        String(url).endsWith("ledger-end")
          ? { offset: 1 }
          : {
              activeContracts: [...snapshot.contracts, market2, book2].map(
                event,
              ),
            },
      ),
    );
    const ids = out.contracts.map((x) => x.id);
    assert.ok(ids.includes("market") && ids.includes("book"));
    assert.ok(!ids.includes("market2") && !ids.includes("book2"));
    assert.equal(warnings.length, 1);
  } finally {
    console.warn = warn;
  }
});
test("catalog cache reuses fresh reads and serves the last good one on failure", async () => {
  let clock = 0,
    reads = 0,
    fail = false;
  const good = { contracts: [] };
  const read = catalogCache(
    async () => {
      reads++;
      if (fail) throw new Error("ledger down");
      return good;
    },
    { freshMs: 1000, staleMs: 5000, now: () => clock },
  );
  const error = console.error;
  console.error = () => {};
  try {
    assert.equal(await read(), good);
    await Promise.all([read(), read()]);
    assert.equal(reads, 1, "fresh result reused");
    clock = 2000;
    fail = true;
    assert.equal(await read(), good, "stale result served on failure");
    clock = 9000;
    await assert.rejects(read(), /ledger down/);
  } finally {
    console.error = error;
  }
  fail = false;
  clock = 20000;
  const before = reads;
  await Promise.all([read(), read(), read()]);
  assert.equal(reads, before + 1, "concurrent reads share one ledger request");
});
