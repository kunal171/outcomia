import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { loadTypeScript } from "./support/typescript.mjs";
const require = createRequire(import.meta.url);
const { BN, Program } = require("@anchor-lang/core");
const { PublicKey, Transaction } = require("@solana/web3.js");
const m = loadTypeScript(new URL("../lib/multi-outcome.ts", import.meta.url));
const creation = loadTypeScript(
  new URL("../lib/multi-outcome-creation.ts", import.meta.url),
);
const idl = JSON.parse(
  readFileSync(new URL("../idl/outcomia.json", import.meta.url)),
);
const p = new Program(idl, { connection: {} });
const key = (n) => new PublicKey(Buffer.alloc(32, n));
const owner = key(2),
  maker = key(3),
  market = key(4),
  mint = key(5),
  bookKey = m.multiBookPda(market);
const terms = {
  resolver: owner,
  fallback: null,
  outcomeLabels: ["A", "B", "C"],
  questionHash: Array(32).fill(1),
  rulesHash: Array(32).fill(2),
  rulesUri: "https://example.com/rules",
  closeTs: new BN(2000000000),
  earliestResolutionTs: null,
  resolutionDelaySeconds: new BN(60),
  payoutPerContract: new BN(1000000),
  priceTick: new BN(10000),
  quantityLot: new BN(3),
};
function fixture() {
  const rows = [1, 2].map((id, i) => ({
    publicKey: m.multiOrderPda(bookKey, new BN(id)),
    account: {
      owner: maker,
      market,
      book: bookKey,
      orderId: new BN(id),
      outcome: [0],
      side: { ask: {} },
      price: new BN(100000),
      quantity: new BN(3),
      remainingQuantity: new BN(3),
      lockedAmount: new BN(3),
      status: { open: {} },
      previous: i ? m.multiOrderPda(bookKey, new BN(1)) : null,
      next: i ? null : m.multiOrderPda(bookKey, new BN(2)),
    },
  }));
  const heads = Array(16).fill(null);
  heads[1] = { order: rows[0].publicKey, ...rows[0].account };
  return {
    rows,
    book: {
      market,
      authority: owner,
      heads,
      nextOrderId: new BN(3),
      openOrderCount: new BN(2),
      accruedCollateralFees: new BN(0),
    },
    market: { terms, collateralMint: mint },
  };
}
test("real IDL encodes OutcomeId tuple and packs FIFO fills with a safe remainder", async () => {
  const f = fixture();
  const plan = await m.buildMultiTrade(
    p,
    market,
    f.market,
    f.book,
    f.rows,
    owner,
    0,
    "bid",
    new BN(100000),
    new BN(9),
    100,
  );
  assert.equal(plan.transaction.instructions.length, 3);
  const decoded = plan.transaction.instructions.map((ix) =>
    p.coder.instruction.decode(ix.data),
  );
  assert.equal(decoded[0].name, "matchMultiOutcomeOrder");
  assert.equal(decoded[0].data.outcome[0], 0);
  assert.equal(decoded[2].name, "placeMultiOutcomeOrder");
  assert.equal(decoded[2].data.quantity.toString(), "3");
  assert.equal(plan.fees.toString(), "6000");
  assert.equal(plan.remaining.toString(), "0");
  assert.ok(m.transactionBytes(plan.transaction, owner) <= 1232);
});
test("broken FIFO links, missing orders, self trades and invalid lots fail closed", async () => {
  const f = fixture();
  f.rows[1].account.previous = null;
  assert.throws(() => m.validateBook(market, f.book, f.rows), /reciprocal/);
  assert.throws(() => m.validateBook(market, fixture().book, []), /incomplete/);
  const g = fixture();
  g.rows[0].account.owner = owner;
  await assert.rejects(
    m.buildMultiTrade(
      p,
      market,
      g.market,
      g.book,
      g.rows,
      owner,
      0,
      "bid",
      new BN(100000),
      new BN(3),
      100,
    ),
    // Buying into your own ask at 0.10: lower the price below 0.10.
    (e) =>
      e instanceof m.SelfTradeError &&
      e.side === "bid" &&
      e.own === 0 &&
      e.price.toString() === "100000" &&
      /own sell order\. Lower your price/.test(e.message),
  );
  assert.throws(
    () => m.validateOrder(terms, 0, new BN(100000), new BN(1)),
    /lot/,
  );
});
test("creation selects bounded direct or chunked maximum terms with exact hash and sizes", async () => {
  const short = await creation.creationTransactions(
    p,
    owner,
    Buffer.alloc(32, 1),
    mint,
    terms,
    "Question",
    "USDC",
  );
  assert.equal(short.uploads.length, 0);
  assert.ok(m.transactionBytes(short.create, owner) <= 1232);
  const long = {
    ...terms,
    fallback: {
      resolver: maker,
      availableTs: new BN(2000000010),
      deadlineTs: new BN(2000000020),
    },
    outcomeLabels: Array.from({ length: 8 }, (_, i) => `${i}${"x".repeat(63)}`),
    rulesUri: `https://${"x".repeat(192)}`,
    quantityLot: new BN(8),
  };
  const plan = await creation.creationTransactions(
    p,
    owner,
    Buffer.alloc(32, 2),
    mint,
    long,
    "Question",
    "USDC",
  );
  assert.ok(plan.uploads.length >= 2);
  assert.ok(plan.cleanup);
  for (const tx of [...plan.uploads, plan.create, plan.cleanup])
    assert.ok(m.transactionBytes(tx, owner) <= 1232);
  const bytes = p.coder.types.encode("multiOutcomeTerms", long),
    decoded = p.coder.instruction.decode(plan.create.instructions[0].data);
  assert.deepEqual(
    [...decoded.data.termsHash],
    [...(await creation.sha256(bytes))],
  );
});
test("smoke discovery filters preserve normal market questions", () => {
  const visibility = loadTypeScript(
    new URL("../lib/market-visibility.ts", import.meta.url),
  );
  assert.equal(
    visibility.visibleMarket(
      "4AhXYjfYy5kVBTyWbmrxFJ7KmydghcaktprU74aVv5kC",
      "Anything",
    ),
    false,
  );
  assert.equal(
    visibility.visibleMarket("other", "SMOKE ONLY - shared wallet settlement"),
    false,
  );
  assert.equal(
    visibility.visibleMarket("other", "Will candidate A win?"),
    true,
  );
  assert.equal(
    visibility.visibleMarket("other", "Will wildfire smoke clear tomorrow?"),
    true,
  ); // Names used by this release's deployment smoke test, for every market kind.
  for (const name of [
    "Smoke test - multi-outcome lifecycle",
    "Smoke test - binary corrections",
    "Smoke test",
    "smoke-test spot",
  ])
    assert.equal(visibility.visibleMarket("other", name), false, name);
  // Unnamed markets (metadata unavailable) stay visible unless listed.
  assert.equal(visibility.visibleMarket("other"), true);
  // The release smoke market stays hidden even without its metadata name.
  assert.equal(
    visibility.visibleMarket("Ey5p8bBin49gfiaCuE7qHPdy8LdomzZX2tQEASbdo8ar"),
    false,
  );
  for (const smoke of [
    "ECxeTETJuskYCPszPsK7LrNo3J5KZ7F3BwSvTQbspus1",
    "FN3grpJFuVNezLkd76iEBsMv54tnLeM3vsAhTL2rfmKX",
  ])
    assert.equal(visibility.visibleMarket(smoke), false, smoke);
});

test("resolution follows stored phase, earliest time, review maturity and exclusive fallback deadline", () => {
  const { resolutionAvailability: available } = loadTypeScript(
    new URL("../lib/multi-outcome-lifecycle.ts", import.meta.url),
  );
  const state = {
    terms: {
      ...terms,
      closeTs: new BN(100),
      earliestResolutionTs: new BN(110),
      resolutionDelaySeconds: new BN(20),
      fallback: {
        resolver: maker,
        availableTs: new BN(130),
        deadlineTs: new BN(180),
      },
    },
    status: { open: {} },
    resolutionPhase: { primary: {} },
    proposal: null,
    finalOutcome: null,
  };
  assert.equal(available(state, owner, true, 105).canPropose, false);
  assert.equal(available(state, owner, true, 110).canPropose, true);
  assert.equal(available(state, maker, true, 130).canPropose, false);
  assert.equal(available(state, owner, true, 130).canPropose, false);
  assert.equal(available(state, maker, false, 130).canActivateFallback, true);
  const activated = {
    ...state,
    status: { frozen: {} },
    resolutionPhase: { fallback: {} },
  };
  assert.equal(available(activated, maker, true, 130).canPropose, true);
  assert.equal(available(activated, maker, false, 130).canPropose, false);
  assert.equal(
    available(activated, maker, true, 130).canActivateFallback,
    false,
  );
  assert.equal(available(activated, maker, true, 180).canPropose, false);
  assert.equal(available(activated, maker, true, 180).canTimeout, true);
  const primaryProposal = {
    ...state,
    status: { proposed: {} },
    proposal: {
      proposedAt: new BN(120),
      outcome: { winner: [[0]] },
      evidenceUri: "ar://proof",
      evidenceHash: Array(32).fill(1),
    },
  };
  assert.equal(available(primaryProposal, maker, true, 131).canPropose, false);
  assert.equal(available(primaryProposal, owner, true, 131).canPropose, false);
  assert.equal(available(primaryProposal, maker, false, 140).canFinalize, true);
  assert.equal(
    available(primaryProposal, maker, false, 140).canActivateFallback,
    false,
  );
  assert.equal(available(primaryProposal, maker, false, 180).canTimeout, false);
});

test("primary corrections stop at earliest resolution plus two review delays", () => {
  const { resolutionAvailability: available } = loadTypeScript(
    new URL("../lib/multi-outcome-lifecycle.ts", import.meta.url),
  );
  // No fallback: earliest 110 + 2 * 20 gives a correction deadline of 150.
  const proposed = {
    terms: {
      ...terms,
      closeTs: new BN(100),
      earliestResolutionTs: new BN(110),
      resolutionDelaySeconds: new BN(20),
      fallback: null,
    },
    status: { proposed: {} },
    resolutionPhase: { primary: {} },
    proposal: {
      proposedAt: new BN(140),
      outcome: { winner: [[0]] },
      evidenceUri: "ar://proof",
      evidenceHash: Array(32).fill(1),
    },
    finalOutcome: null,
  };
  assert.equal(
    available(proposed, owner, true, 149).correctionDeadline.toNumber(),
    150,
  );
  assert.equal(available(proposed, owner, true, 149).canPropose, true);
  // Still before maturity (160), but the correction window has closed.
  assert.equal(available(proposed, owner, true, 150).canPropose, false);
  assert.equal(available(proposed, owner, false, 160).canFinalize, true);
});

test("mutable owner/market account scans bypass discovery cache", async () => {
  const { createRpcFetch } = loadTypeScript(
    new URL("../lib/rpc-transport.ts", import.meta.url),
  );
  let scans = 0;
  const transport = createRpcFetch(
    ["https://rpc.fixture.invalid"],
    async (_url, init) => {
      const request = JSON.parse(init.body);
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: request.id,
          result:
            request.method === "getGenesisHash"
              ? "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG"
              : ++scans,
        }),
        { headers: { "content-type": "application/json" } },
      );
    },
  );
  const read = async (filters) =>
    (
      await transport("https://rpc.fixture.invalid", {
        method: "POST",
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "getProgramAccounts",
          params: [market.toBase58(), { filters }],
        }),
      })
    ).json();
  const filtered = [{ memcmp: { offset: 40, bytes: owner.toBase58() } }];
  assert.equal((await read(filtered)).result, 1);
  assert.equal((await read(filtered)).result, 2);
  const discovery = [{ memcmp: { offset: 0, bytes: "aDiscriminator" } }];
  assert.equal((await read(discovery)).result, 3);
  assert.equal((await read(discovery)).result, 3);
});

test("wallet activity filters owners and verifies canonical positions and markets", async () => {
  const { loadMultiWallet } = loadTypeScript(
    new URL("../lib/multi-outcome-wallet.ts", import.meta.url),
  );
  const id = Buffer.alloc(32, 7);
  let key = m.multiMarketPda(id);
  let position = {
    owner,
    market: key,
    free: Array.from({ length: 8 }, () => new BN(3)),
    locked: Array.from({ length: 8 }, () => new BN(0)),
  };
  const reader = {
    account: {
      multiOutcomePosition: {
        all: async (filters) => {
          assert.equal(filters[0].memcmp.offset, 40);
          return [
            { publicKey: m.multiPositionPda(key, owner), account: position },
          ];
        },
      },
      multiOutcomeMarket: {
        fetchNullable: async () => ({
          marketId: [...id],
          terms,
          collateralMint: mint,
        }),
      },
      marketMetadata: {
        fetchNullable: async () => ({
          market: key,
          displayName: "Three-way",
          quoteSymbol: "USDC",
        }),
      },
    },
  };
  const result = await loadMultiWallet(reader, owner, "positions");
  assert.equal(result.length, 1);
  assert.equal(result[0].name, "Three-way");
  assert.equal(result[0].decimals, 6);
  // Club multi-outcome markets hold the same positions under their own address.
  const { clubMultiMarketPda } = loadTypeScript(
    new URL("../lib/clubs.ts", import.meta.url),
  );
  key = clubMultiMarketPda(id);
  position = { ...position, market: key };
  assert.equal((await loadMultiWallet(reader, owner, "positions")).length, 1);
  position = { ...position, owner: maker };
  await assert.rejects(
    loadMultiWallet(reader, owner, "positions"),
    /position identity/,
  );
});

test("IDL sync preserves compiled account and field order when signatures change", async () => {
  const { mergeIdl } = await import("./support/idl-sync.mjs");
  const before = {
    instructions: [
      {
        name: "trade",
        accounts: [{ name: "maker" }, { name: "taker" }],
        docs: ["Existing docs"],
      },
    ],
    types: [
      {
        name: "Balance",
        type: {
          kind: "struct",
          fields: [
            { name: "free", type: "u64" },
            { name: "locked", type: "u64" },
          ],
        },
      },
    ],
  };
  const after = {
    instructions: [
      { name: "trade", accounts: [{ name: "taker" }, { name: "maker" }] },
    ],
    types: [
      {
        name: "Balance",
        type: {
          kind: "struct",
          fields: [
            { name: "locked", type: "u64" },
            { name: "free", type: "u64" },
          ],
        },
      },
    ],
  };
  const merged = mergeIdl(before, after);
  assert.deepEqual(
    merged.instructions[0].accounts,
    after.instructions[0].accounts,
  );
  assert.deepEqual(merged.types[0].type.fields, after.types[0].type.fields);
  assert.deepEqual(merged.instructions[0].docs, ["Existing docs"]);
});

/** Builds a linked, validated book from [outcome, side, price, quantity, ownerKey]
 * specs in time order; each outcome/side queue is sorted by price-time priority. */
function linkedBook(specs, count = 3) {
  const rows = specs.map(([outcome, side, price, quantity, who], i) => ({
    publicKey: m.multiOrderPda(bookKey, new BN(i + 1)),
    account: {
      owner: who,
      market,
      book: bookKey,
      orderId: new BN(i + 1),
      outcome: [outcome],
      side: { [side]: {} },
      price: new BN(price),
      quantity: new BN(quantity),
      remainingQuantity: new BN(quantity),
      lockedAmount: new BN(side === "bid" ? price * quantity : quantity),
      status: { open: {} },
      previous: null,
      next: null,
    },
  }));
  const heads = Array(16).fill(null);
  for (let slot = 0; slot < 16; slot++) {
    const queue = rows
      .filter((r) => m.slot(r.account.outcome[0], m.sideOf(r.account)) === slot)
      .sort((a, b) => m.priority(a.account, b.account));
    queue.forEach((r, i) => {
      r.account.previous = queue[i - 1]?.publicKey ?? null;
      r.account.next = queue[i + 1]?.publicKey ?? null;
    });
    if (queue[0])
      heads[slot] = { order: queue[0].publicKey, ...queue[0].account };
  }
  return {
    rows,
    book: {
      market,
      authority: owner,
      heads,
      nextOrderId: new BN(rows.length + 1),
      openOrderCount: new BN(rows.length),
      accruedCollateralFees: new BN(0),
    },
    market: {
      terms: {
        ...terms,
        outcomeLabels: Array.from({ length: count }, (_, i) => `O${i}`),
        quantityLot: new BN(3),
      },
      collateralMint: mint,
    },
  };
}
const plan = (f, outcome, side, price, quantity, complement = true) =>
  m.buildMultiTrade(
    p,
    market,
    f.market,
    f.book,
    f.rows,
    owner,
    outcome,
    side,
    new BN(price),
    new BN(quantity),
    100,
    complement,
  );
const names = (r) =>
  r.transaction.instructions.map(
    (ix) => p.coder.instruction.decode(ix.data).name,
  );

test("a cheaper full set fills before direct asks, then direct liquidity", async () => {
  const other = key(6);
  // Outcome 1 and 2 bids sum to 0.55, so outcome 0 buys at 0.45 via a full set,
  // cheaper than the direct 0.48 ask.
  const f = linkedBook([
    [1, "bid", 300000, 3, maker],
    [2, "bid", 250000, 6, other],
    [0, "ask", 480000, 3, maker],
  ]);
  const r = await plan(f, 0, "bid", 500000, 6);
  assert.deepEqual(names(r), [
    "matchMultiOutcomeComplement",
    "matchMultiOutcomeOrder",
  ]);
  // 3 x 0.45 + 3 x 0.48 = 2.79; fees 1% of each leg's notional, rounded up.
  assert.equal(r.cost.toString(), "2790000");
  assert.equal(r.fees.toString(), String(13500 + 14400));
  assert.equal(r.remaining.toString(), "0");
  // Remaining accounts: [order, next, cash, position] for outcome 1 then 2.
  const ix = r.transaction.instructions[0];
  const fixed = idl.instructions.find(
    (i) => i.name === "match_multi_outcome_complement",
  ).accounts.length;
  const tail = ix.keys.slice(fixed).map((k) => k.pubkey);
  assert.equal(tail.length, 8);
  assert.ok(tail[0].equals(f.rows[0].publicKey));
  assert.ok(
    tail[1].equals(new PublicKey(idl.address)),
    "completed head without successor",
  );
  assert.ok(tail[4].equals(f.rows[1].publicKey));
  assert.ok(
    tail[5].equals(new PublicKey(idl.address)),
    "partial head keeps no successor",
  );
  assert.ok(tail[7].equals(m.multiPositionPda(market, other)));
  assert.ok(m.transactionBytes(r.transaction, owner) <= 1232);
});

test("sells merge against every other outcome's best ask", async () => {
  const f = linkedBook([
    [1, "ask", 400000, 3, maker],
    [2, "ask", 350000, 3, key(6)],
  ]);
  // Selling outcome 0 at 0.20 or better receives 1 - 0.40 - 0.35 = 0.25.
  const r = await plan(f, 0, "ask", 200000, 3);
  assert.deepEqual(names(r), ["matchMultiOutcomeComplement"]);
  assert.equal(r.cost.toString(), "750000");
});

test("remainders rest only when no full set or direct order still crosses", async () => {
  const f = linkedBook([
    [1, "bid", 300000, 3, maker],
    [2, "bid", 250000, 3, key(6)],
  ]);
  // 0.44 + 0.55 < 1: no full set, so the bid rests.
  const rest = await plan(f, 0, "bid", 440000, 3);
  assert.deepEqual(names(rest), ["placeMultiOutcomeOrder"]);
  // Four crossing heads per outcome exceed the three-instruction cap: no unsafe rest.
  const deep = linkedBook([
    ...[0, 1, 2, 3].map((i) => [1, "bid", 300000 - i * 10000, 3, maker]),
    ...[0, 1, 2, 3].map((i) => [2, "bid", 250000, 3, key(6)]),
  ]);
  const capped = await plan(deep, 0, "bid", 600000, 15);
  assert.ok(names(capped).every((n) => n === "matchMultiOutcomeComplement"));
  assert.ok(capped.remaining.gtn(0));
  assert.ok(!names(capped).includes("placeMultiOutcomeOrder"));
});

test("own orders heading another outcome block a full set", async () => {
  const f = linkedBook([
    [1, "bid", 300000, 3, owner],
    [2, "bid", 250000, 3, maker],
  ]);
  // The set fills at 1 − 0.30 − 0.25 = 0.45: a buy below 0.45 stays clear.
  await assert.rejects(
    plan(f, 0, "bid", 500000, 3),
    (e) =>
      e instanceof m.SelfTradeError &&
      e.own === 1 &&
      e.price.toString() === "450000" &&
      /own buy order on another outcome/.test(e.message),
  );
  const all = linkedBook([
    [1, "bid", 300000, 3, owner],
    [2, "bid", 250000, 3, owner],
  ]);
  await assert.rejects(
    plan(all, 0, "bid", 500000, 3),
    (e) => e.own === 2 && /buy orders on the other outcomes/.test(e.message),
  );
  // Below the set price the order rests, so it never meets them.
  assert.deepEqual(names(await plan(all, 0, "bid", 440000, 3)), [
    "placeMultiOutcomeOrder",
  ]);
});

test("own best price flags only when the first fill is the trader's own", () => {
  const own = (rows, side) => {
    const f = linkedBook(rows);
    return m
      .ownBestPrice(f.market, f.book, f.rows, 0, side, true, owner)
      ?.toString();
  };
  // Seeded book: the trader bids on every other outcome (0.47 + 0.19 here).
  const seeded = [
    [1, "bid", 470000, 1, owner],
    [2, "bid", 190000, 1, owner],
    [0, "bid", 170000, 1, owner],
  ];
  assert.equal(own(seeded, "bid"), "340000");
  // Selling outcome 0 meets the trader's own 0.17 bid.
  assert.equal(own(seeded, "ask"), "170000");
  // Someone else's cheaper ask comes first: no self-trade at the best price.
  assert.equal(
    own([...seeded, [0, "ask", 300000, 1, maker]], "bid"),
    undefined,
  );
  // Another maker in the set: the set still includes the trader's order.
  assert.equal(
    own(
      [
        [1, "bid", 470000, 1, owner],
        [2, "bid", 190000, 1, maker],
      ],
      "bid",
    ),
    "340000",
  );
  assert.equal(
    own(
      [
        [1, "bid", 470000, 1, maker],
        [2, "bid", 190000, 1, key(6)],
      ],
      "bid",
    ),
    undefined,
  );
  const f = linkedBook(seeded);
  assert.deepEqual(
    Array.from(
      m.fullSetQuote(f.market, f.book, 0, "bid", f.rows).makers,
      String,
    ),
    [owner, owner].map(String),
  );
});

test("with complementary matching disabled only direct liquidity is used", async () => {
  const f = linkedBook([
    [1, "bid", 300000, 3, maker],
    [2, "bid", 250000, 3, key(6)],
  ]);
  const r = await plan(f, 0, "bid", 500000, 3, false);
  assert.deepEqual(names(r), ["placeMultiOutcomeOrder"]);
});

const tables = loadTypeScript(
  new URL("../lib/market-lookup-table.ts", import.meta.url),
);
const {
  AddressLookupTableAccount,
  AddressLookupTableProgram,
} = require("@solana/web3.js");
const frozenTable = (addresses, extra = {}) =>
  new AddressLookupTableAccount({
    key: key(99),
    state: {
      deactivationSlot: BigInt("18446744073709551615"),
      lastExtendedSlot: 0,
      lastExtendedSlotStartIndex: 0,
      authority: undefined,
      addresses,
      ...extra,
    },
  });
const { TransactionMessage, VersionedTransaction } = require("@solana/web3.js");
/** Real encoded size of a planned v0 transaction, independent of the planner. */
const v0Bytes = (r, table) =>
  new VersionedTransaction(
    new TransactionMessage({
      payerKey: owner,
      recentBlockhash: PublicKey.default.toBase58(),
      instructions: r.transaction.instructions,
    }).compileToV0Message([table]),
  ).serialize().length;
const planWith = (f, outcome, side, price, quantity, table) =>
  m.buildMultiTrade(
    p,
    market,
    f.market,
    f.book,
    f.rows,
    owner,
    outcome,
    side,
    new BN(price),
    new BN(quantity),
    100,
    true,
    [],
    table,
  );

test("eight-outcome full sets need the market table, then fit as v0", async () => {
  // Distinct makers, each head with a successor: the largest packet case.
  const specs = [];
  for (let j = 1; j < 8; j++) {
    specs.push([j, "bid", 50000, 6, key(20 + j)]);
    specs.push([j, "bid", 40000, 3, key(40 + j)]);
  }
  const f = linkedBook(specs, 8);
  // Without a table the planner explains that one is needed.
  await assert.rejects(plan(f, 0, "bid", 800000, 3), /lookup table/);
  const withDirect = linkedBook([...specs, [0, "ask", 700000, 3, maker]], 8);
  const fallback = await plan(withDirect, 0, "bid", 800000, 3);
  assert.deepEqual(names(fallback), ["matchMultiOutcomeOrder"]);
  assert.equal(fallback.needsLookupTable, true);
  // With the frozen market table the full set fits in a v0 transaction.
  const table = frozenTable(tables.marketTableAddresses(market, mint));
  const r = await planWith(f, 0, "bid", 800000, 3, table);
  assert.deepEqual(names(r), ["matchMultiOutcomeComplement"]);
  assert.equal(r.lookupTable, table);
  assert.equal(r.remaining.toString(), "0");
  assert.ok(v0Bytes(r, table) <= 1232);
});

test("when every head would complete, one lot less keeps the packet small", async () => {
  // Every head holds exactly 6 with a successor: filling 6 needs 7 successor
  // accounts and overflows even with the table, so the planner fills 3.
  const specs = [];
  for (let j = 1; j < 8; j++) {
    specs.push([j, "bid", 50000, 6, key(20 + j)]);
    specs.push([j, "bid", 40000, 3, key(40 + j)]);
  }
  const f = linkedBook(specs, 8);
  const table = frozenTable(tables.marketTableAddresses(market, mint));
  const r = await planWith(f, 0, "bid", 800000, 6, table);
  const ix = r.transaction.instructions[0];
  const decoded = p.coder.instruction.decode(ix.data);
  assert.equal(decoded.name, "matchMultiOutcomeComplement");
  assert.equal(decoded.data.quantity.toString(), "3");
  const fixed = idl.instructions.find(
    (i) => i.name === "match_multi_outcome_complement",
  ).accounts.length;
  const nexts = ix.keys.slice(fixed).filter((_, i) => i % 4 === 1);
  assert.ok(nexts.every((k) => k.pubkey.equals(new PublicKey(idl.address))));
  // The rest is left for another transaction rather than resting crossed.
  assert.equal(r.remaining.toString(), "3");
  assert.ok(v0Bytes(r, table) <= 1232);
});

test("only a frozen, active table with exactly the market's addresses is used", () => {
  const addresses = tables.marketTableAddresses(market, mint);
  assert.equal(addresses.length, 9);
  assert.ok(addresses[0].equals(market));
  assert.ok(tables.validMarketTable(frozenTable(addresses), market, mint));
  assert.ok(
    !tables.validMarketTable(
      frozenTable(addresses, { authority: owner }),
      market,
      mint,
    ),
  );
  assert.ok(
    !tables.validMarketTable(
      frozenTable(addresses, { deactivationSlot: 5n }),
      market,
      mint,
    ),
  );
  assert.ok(
    !tables.validMarketTable(frozenTable(addresses.slice(0, 8)), market, mint),
  );
  assert.ok(
    !tables.validMarketTable(
      frozenTable([...addresses.slice(1), market]),
      market,
      mint,
    ),
  );
  assert.ok(!tables.validMarketTable(frozenTable(addresses), key(77), mint));
});

test("table creation creates, fills and freezes in one transaction", () => {
  const { table, instructions } = tables.createMarketTableInstructions(
    owner,
    market,
    mint,
    1234,
  );
  assert.equal(instructions.length, 3);
  assert.ok(
    instructions.every((ix) =>
      ix.programId.equals(AddressLookupTableProgram.programId),
    ),
  );
  assert.ok(instructions[1].keys[0].pubkey.equals(table));
  assert.ok(
    m.transactionBytes(new Transaction().add(...instructions), owner) <= 1232,
  );
});

test("full-set quotes price each outcome through the others' best orders", () => {
  const f = linkedBook([
    [1, "bid", 300000, 6, maker],
    [2, "bid", 250000, 3, key(6)],
    [1, "ask", 400000, 3, maker],
  ]);
  const buy = m.fullSetQuote(f.market, f.book, 0, "bid", f.rows);
  assert.equal(buy.price.toString(), "450000");
  assert.equal(buy.quantity.toString(), "3");
  // Outcome 2 has no ask, so no full-set sell quote exists.
  assert.equal(m.fullSetQuote(f.market, f.book, 0, "ask", f.rows), null);
});

test("best fill price takes the better of the direct and full-set routes", () => {
  const others = [
    [1, "bid", 300000, 6, maker],
    [2, "bid", 250000, 3, key(6)],
  ];
  const best = (rows, side, complementary = true) => {
    const f = linkedBook(rows);
    return m
      .bestFillPrice(f.market, f.book, f.rows, 0, side, complementary)
      ?.toString();
  };
  // No ask on outcome 0: buying fills only through the full set (1 − 0.30 − 0.25).
  assert.equal(best(others, "bid"), "450000");
  assert.equal(best(others, "bid", false), undefined);
  // A cheaper direct ask wins; a dearer one loses to the full set.
  assert.equal(
    best([...others, [0, "ask", 400000, 1, maker]], "bid"),
    "400000",
  );
  assert.equal(
    best([...others, [0, "ask", 500000, 1, maker]], "bid"),
    "450000",
  );
  // Selling with no full-set route uses the best direct bid.
  assert.equal(
    best([...others, [0, "bid", 200000, 1, maker]], "ask"),
    "200000",
  );
});

test("wallet lists only multi-outcome positions that hold contracts", () => {
  const { holdsContracts } = loadTypeScript(
    new URL("../lib/multi-outcome-wallet.ts", import.meta.url),
  );
  const { BN } = require("@anchor-lang/core");
  const position = (free, locked) => ({
    position: {
      free: free.map((n) => new BN(n)),
      locked: locked.map((n) => new BN(n)),
    },
  });
  assert.equal(holdsContracts({ position: null }), false);
  assert.equal(holdsContracts(position([0, 0, 0], [0, 0, 0])), false);
  assert.equal(holdsContracts(position([0, 2, 0], [0, 0, 0])), true);
  assert.equal(holdsContracts(position([0, 0, 0], [0, 0, 1])), true);
});

const cm = loadTypeScript(
  new URL("../lib/club-multi-outcome.ts", import.meta.url),
);
const shared = loadTypeScript(new URL("../lib/shared.ts", import.meta.url));
const clubKey = key(9);
const clubTrading = (members, membersOnly = true) => ({
  club: clubKey,
  clubMarket: key(10),
  membersOnly,
  members: new Set(members.map((k) => k.toBase58())),
});
const clubPlan = (f, club, outcome, side, price, quantity) =>
  m.buildMultiTrade(
    p,
    market,
    f.market,
    f.book,
    f.rows,
    owner,
    outcome,
    side,
    new BN(price),
    new BN(quantity),
    100,
    true,
    [],
    null,
    club,
  );

test("club full sets append each maker's membership after the maker groups", async () => {
  const other = key(6);
  const f = linkedBook([
    [1, "bid", 300000, 3, maker],
    [2, "bid", 250000, 6, other],
    [0, "ask", 480000, 3, maker],
  ]);
  const r = await clubPlan(
    f,
    clubTrading([owner, maker, other]),
    0,
    "bid",
    500000,
    6,
  );
  assert.deepEqual(names(r), [
    "matchClubMultiOutcomeComplement",
    "matchClubMultiOutcomeOrder",
  ]);
  const ix = r.transaction.instructions[0];
  const fixed = idl.instructions.find(
    (i) => i.name === "match_club_multi_outcome_complement",
  ).accounts.length;
  const tail = ix.keys.slice(fixed).map((k) => k.pubkey);
  assert.equal(tail.length, 10);
  assert.ok(tail[0].equals(f.rows[0].publicKey));
  assert.ok(tail[8].equals(shared.clubMemberPda(clubKey, maker)));
  assert.ok(tail[9].equals(shared.clubMemberPda(clubKey, other)));
  assert.equal(r.remaining.toString(), "0");
  assert.ok(m.transactionBytes(r.transaction, owner) <= 1232);
  // A public club market reads no membership records.
  const open = await clubPlan(f, clubTrading([], false), 0, "bid", 500000, 6);
  const openIx = open.transaction.instructions[0];
  assert.equal(openIx.keys.length - fixed, 8);
});

test("members-only club trades refuse outsiders and departed makers", async () => {
  const other = key(6);
  const f = linkedBook([
    [1, "bid", 300000, 3, maker],
    [2, "bid", 250000, 6, other],
  ]);
  await assert.rejects(
    clubPlan(f, clubTrading([maker, other]), 0, "bid", 500000, 3),
    /member/i,
  );
  await assert.rejects(
    clubPlan(f, clubTrading([owner, maker]), 0, "bid", 500000, 3),
    /left the club/,
  );
});

test("an unmatched club order rests through the club placement", async () => {
  const f = linkedBook([[0, "ask", 480000, 3, maker]]);
  const r = await clubPlan(f, clubTrading([owner, maker]), 1, "bid", 100000, 3);
  assert.deepEqual(names(r), ["placeClubMultiOutcomeOrder"]);
});

test("club creation stages the terms, creates with the buffer and recovers rent", async () => {
  const id = new Uint8Array(32).fill(7);
  const plan = await cm.clubCreationTransactions(
    p,
    owner,
    clubKey,
    id,
    mint,
    terms,
    "Club question",
    true,
    null,
  );
  const decode = (tx) =>
    tx.instructions.map((ix) => p.coder.instruction.decode(ix.data));
  const writes = plan.uploads.flatMap(decode);
  assert.ok(writes.length >= 1);
  assert.ok(writes.every((d) => d.name === "writeClubMultiOutcomeTerms"));
  const [create] = decode(plan.create);
  assert.equal(create.name, "createClubMultiOutcomeMarket");
  assert.ok("membersOnly" in create.data.access);
  const bytes = p.coder.types.encode("multiOutcomeTerms", terms);
  assert.equal(
    Buffer.from(create.data.termsHash).toString("hex"),
    Buffer.from(await creation.sha256(bytes)).toString("hex"),
  );
  const buffer = creation.termsBufferPda(owner, id);
  assert.ok(plan.create.instructions[0].keys.at(-1).pubkey.equals(buffer));
  assert.ok(plan.market.equals(cm.clubMultiMarketPda(id)));
  assert.equal(decode(plan.cleanup)[0].name, "closeMultiOutcomeTerms");
  await assert.rejects(
    cm.clubCreationTransactions(
      p,
      owner,
      clubKey,
      id,
      mint,
      { ...terms, resolver: maker },
      "Club question",
      true,
      null,
    ),
    /no fallback resolver/,
  );
});

test("club multi-outcome settlement waits for resolution and the club's fees", () => {
  const zero = new BN(0);
  const market = (status, supplies = [zero, zero, zero], reserve = zero) => ({
    status: { [status]: {} },
    terms: { closeTs: new BN(100) },
    supplies,
    backingReserve: reserve,
  });
  assert.equal(cm.multiSettleState(market("open"), zero, false, 200), null);
  assert.equal(
    cm.multiSettleState(market("resolved"), zero, false, 0),
    "ready",
  );
  assert.equal(
    cm.multiSettleState(market("resolved"), new BN(5), false, 0),
    "fees",
  );
  assert.equal(
    cm.multiSettleState(market("resolved"), zero, true, 0),
    "settled",
  );
  // An empty draft settles once its close time passes.
  assert.equal(cm.multiSettleState(market("draft"), zero, false, 99), null);
  assert.equal(cm.multiSettleState(market("draft"), zero, false, 100), "ready");
  assert.equal(
    cm.multiSettleState(
      market("draft", [new BN(3), zero, zero]),
      zero,
      false,
      100,
    ),
    null,
  );
});
