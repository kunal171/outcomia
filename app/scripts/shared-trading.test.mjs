// Execute the actual planner and Anchor instruction encoder without a wallet or network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { loadTypeScript } from "./support/typescript.mjs";
const indexed = loadTypeScript(
  new URL("../lib/indexed-accounts.ts", import.meta.url),
);
const require = createRequire(import.meta.url),
  { BN, Program } = require("@anchor-lang/core"),
  { PublicKey, Connection, Transaction } = require("@solana/web3.js");
const idl = JSON.parse(
    readFileSync(new URL("../idl/outcomia.json", import.meta.url), "utf8"),
  ),
  programId = new PublicKey(idl.address),
  p = new Program(idl, { connection: new Connection("http://127.0.0.1:8899") });
const derive = (seed, ...parts) =>
  PublicKey.findProgramAddressSync([Buffer.from(seed), ...parts], programId)[0];
const selfTrade = loadTypeScript(
  new URL("../lib/self-trade.ts", import.meta.url),
);
const mod = { exports: {} };
runInNewContext(
  ts.transpileModule(
    readFileSync(new URL("../lib/shared.ts", import.meta.url), "utf8"),
    {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2020,
      },
    },
  ).outputText,
  {
    module: mod,
    exports: mod.exports,
    Buffer,
    process: { env: {} },
    require: (name) =>
      name === "./indexed-accounts"
        ? indexed
        : name === "./self-trade"
          ? selfTrade
          : name === "./solana"
            ? { PROGRAM_ID: programId }
            : name === "./outcomia"
              ? {
                  deriveProtocolConfigPda: () => derive("protocol_config"),
                  deriveVaultAuthorityPda: (m) =>
                    derive("vault-authority", m.toBuffer()),
                  deriveVaultPda: (m, mint) =>
                    derive("vault", m.toBuffer(), mint.toBuffer()),
                  TOKEN_PROGRAM_ID: new PublicKey(
                    "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
                  ),
                }
              : name === "./prediction"
                ? {
                    derivePredictionPositionPda: (market, owner) =>
                      derive(
                        "prediction_position",
                        market.toBuffer(),
                        owner.toBuffer(),
                      ),
                  }
                : require(name),
  },
);
const s = mod.exports,
  key = (n) => new PublicKey(Buffer.alloc(32, n)),
  bn = (n) => new BN(String(n)),
  owner = key(1),
  maker = key(2),
  market = key(3),
  base = key(4),
  quote = key(5);
function fixture(prediction = false) {
  return {
    key: s.sharedBookPda(market),
    book: {
      market,
      authority: owner,
      kind: prediction ? { prediction: {} } : { spot: {} },
      baseMint: prediction ? PublicKey.default : base,
      quoteMint: quote,
      baseDecimals: 0,
      quoteDecimals: 6,
      priceTick: bn(10),
      quantityLot: bn(1),
      payoutPerContract: bn(prediction ? 1_000_000 : 0),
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
function add(
  f,
  id,
  price,
  quantity = 1,
  side = "ask",
  outcome = "spot",
  wallet = maker,
) {
  const orderKey = s.sharedOrderPda(f.key, bn(id)),
    levelKey = s.sharedLevelPda(f.key, outcome, side, bn(price));
  let l = f.levels.find((r) => r.publicKey.equals(levelKey));
  if (!l) {
    l = {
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
        rentPayer: wallet,
      },
    };
    f.levels.push(l);
  }
  const previous = l.account.lastOrder;
  if (previous)
    f.orders.find((r) => r.publicKey.equals(previous)).account.nextOrder =
      orderKey;
  f.orders.push({
    publicKey: orderKey,
    account: {
      owner: wallet,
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
      lockedCollateral: bn(side === "ask" ? quantity : price * quantity),
      status: { open: {} },
    },
  });
  l.account.firstOrder ??= orderKey;
  l.account.lastOrder = orderKey;
  l.account.orderCount = l.account.orderCount.addn(1);
  l.account.totalRemainingQuantity =
    l.account.totalRemainingQuantity.addn(quantity);
  const sorted = f.levels
    .filter((r) => outcome in r.account.outcome && side in r.account.side)
    .sort((a, b) =>
      side === "ask"
        ? a.account.price.cmp(b.account.price)
        : b.account.price.cmp(a.account.price),
    );
  sorted.forEach((r, i) => {
    r.account.betterPrice = sorted[i - 1]?.account.price ?? null;
    r.account.worsePrice = sorted[i + 1]?.account.price ?? null;
  });
  return orderKey;
}
const name = (i) => p.coder.instruction.decode(i.data).name;
function account(i, n) {
  const instruction = idl.instructions.find(
    (x) => x.name === name(i).replace(/[A-Z]/g, (c) => "_" + c.toLowerCase()),
  );
  return i.keys[instruction.accounts.findIndex((x) => x.name === n)].pubkey;
}

test("empty spot uses one shared placement and program-ID optional sentinels", async () => {
  const f = fixture(),
    r = await s.buildSharedTrade(p, f, owner, "spot", "bid", bn(100), bn(3));
  assert.equal(r.instructions.length, 1);
  assert.equal(name(r.instructions[0]), "placeSharedOrder");
  assert(account(r.instructions[0], "position").equals(programId));
  assert(
    account(r.instructions[0], "quote_balance").equals(
      s.assetBalancePda(owner, quote),
    ),
  );
  assert(r.remaining.isZero());
});
test("same-price FIFO append and sorted insertion encode exact neighbors", async () => {
  const f = fixture(),
    old = add(f, 1, 100, 2, "bid");
  add(f, 2, 80, 1, "bid");
  const append = await s.buildSharedTrade(
    p,
    f,
    owner,
    "spot",
    "bid",
    bn(100),
    bn(1),
  );
  assert(account(append.instructions[0], "tail").equals(old));
  const middle = await s.buildSharedTrade(
    p,
    f,
    owner,
    "spot",
    "bid",
    bn(90),
    bn(1),
  );
  assert(
    account(middle.instructions[0], "better_level").equals(
      s.sharedLevelPda(f.key, "spot", "bid", bn(100)),
    ),
  );
  assert(
    account(middle.instructions[0], "worse_level").equals(
      s.sharedLevelPda(f.key, "spot", "bid", bn(80)),
    ),
  );
});
test("two FIFO fills promote the next head then post a safe remainder", async () => {
  const f = fixture(),
    first = add(f, 1, 100),
    second = add(f, 2, 100);
  const r = await s.buildSharedTrade(
    p,
    f,
    owner,
    "spot",
    "bid",
    bn(100),
    bn(3),
  );
  assert.deepEqual(Array.from(r.instructions, name), [
    "matchSharedOrder",
    "matchSharedOrder",
    "placeSharedOrder",
  ]);
  assert(account(r.instructions[0], "next_order").equals(second));
  assert(account(r.instructions[1], "level_rent_recipient").equals(maker));
  assert(account(r.instructions[0], "maker_order").equals(first));
  assert(f.orders[0].account.remainingQuantity.eqn(1));
});
test("crossing three-maker cap never posts an unsafe remainder", async () => {
  const f = fixture();
  for (let i = 1; i <= 4; i++) add(f, i, 100 + i * 10);
  const r = await s.buildSharedTrade(
    p,
    f,
    owner,
    "spot",
    "bid",
    bn(200),
    bn(4),
  );
  assert.equal(r.instructions.length, 3);
  assert(r.remaining.eqn(1));
  assert(r.instructions.every((i) => name(i) === "matchSharedOrder"));
  // Every fill quotes the snapshot's fee, so a later fee change is refused.
  assert(
    r.instructions.every(
      (i) => p.coder.instruction.decode(i.data).data.expectedFeeBps === 25,
    ),
  );
});
test("prediction trades bind global collateral and question-specific positions", async () => {
  const f = fixture(true);
  add(f, 1, 400_000, 2, "ask", "no");
  const r = await s.buildSharedTrade(
    p,
    f,
    owner,
    "no",
    "bid",
    bn(500_000),
    bn(1),
  );
  assert.equal(r.instructions.length, 1);
  assert(account(r.instructions[0], "taker_base").equals(programId));
  assert(
    account(r.instructions[0], "taker_quote").equals(
      s.assetBalancePda(owner, quote),
    ),
  );
  assert(
    account(r.instructions[0], "taker_position").equals(
      derive("prediction_position", market.toBuffer(), owner.toBuffer()),
    ),
  );
});
test("self-trade and bad increments fail before building a signed transaction", async () => {
  const f = fixture();
  add(f, 1, 100, 1, "ask", "spot", owner);
  await assert.rejects(
    s.buildSharedTrade(p, f, owner, "spot", "bid", bn(100), bn(1)),
    (e) =>
      e instanceof selfTrade.SelfTradeError &&
      e.own === 0 &&
      e.price.toString() === "100" &&
      /your own sell order/.test(e.message),
  );
  // Your NO bid at 0.40 is what a YES buy at 0.60 or more would fill.
  const g = fixture(true);
  add(g, 1, 400_000, 2, "bid", "no", owner);
  await assert.rejects(
    s.buildSharedTrade(p, g, owner, "yes", "bid", bn(650_000), bn(1), [], true),
    (e) =>
      e.own === 1 &&
      e.price.toString() === "600000" &&
      /own buy order on another outcome/.test(e.message),
  );
  await assert.rejects(
    s.buildSharedTrade(p, fixture(), owner, "spot", "bid", bn(101), bn(1)),
    /increments/,
  );
});
test("owner cancellation has no lifecycle gate and returns rent to the original payer", async () => {
  const f = fixture(),
    o = add(f, 1, 100, 1, "ask", "spot", owner);
  const i = await s.cancelShared(p, f, owner, o);
  assert.equal(name(i), "cancelSharedOrder");
  assert(account(i, "level_rent_recipient").equals(owner));
  await assert.rejects(s.cancelShared(p, f, maker, o), /owner/);
});
test("closing a finished order pays its rent to the order's owner", async () => {
  const f = fixture(),
    o = add(f, 1, 100, 1, "ask", "spot", maker);
  const i = await s.closeFinishedShared(p, f, o);
  assert.equal(name(i), "closeFinishedSharedOrder");
  assert.deepEqual(
    i.keys.map((k) => [k.pubkey.toBase58(), k.isWritable, k.isSigner]),
    [
      [o.toBase58(), true, false],
      [maker.toBase58(), true, false],
    ],
  );
  await assert.rejects(s.closeFinishedShared(p, f, key(99)), /not found/);
});
test("packet guard accepts a normal trade and rejects excessive account batches", async () => {
  const f = fixture(),
    r = await s.buildSharedTrade(p, f, owner, "spot", "bid", bn(100), bn(1));
  s.assertSharedTransactionFits(
    new Transaction().add(...r.instructions),
    owner,
  );
  const tx = new Transaction();
  for (let i = 1; i <= 40; i++)
    tx.add({
      ...r.instructions[0],
      keys: [
        ...r.instructions[0].keys,
        { pubkey: key(i + 50), isSigner: false, isWritable: true },
      ],
    });
  assert.throws(() => s.assertSharedTransactionFits(tx, owner), /packet limit/);
});

test("a zero-notional dust remainder stays free without rolling back valid fills", async () => {
  const f = fixture();
  f.book.baseDecimals = 6;
  f.book.priceTick = bn(1);
  add(f, 1, 10000, 100);
  const r = await s.buildSharedTrade(
    p,
    f,
    owner,
    "spot",
    "bid",
    bn(10000),
    bn(101),
  );
  assert.equal(r.instructions.length, 1);
  assert.equal(name(r.instructions[0]), "matchSharedOrder");
  assert.equal(r.stopReason, "zero-notional");
  assert(r.remaining.eqn(1));
});

test("binary bids take cheaper liquidity through the other outcome first", async () => {
  const f = fixture(true),
    noBid = add(f, 1, 400_000, 2, "bid", "no"),
    yesAsk = add(f, 2, 620_000, 1, "ask", "yes");
  // A NO bid at 0.40 sells YES at an effective 0.60, cheaper than the 0.62 ask.
  const r = await s.buildSharedTrade(
    p,
    f,
    owner,
    "yes",
    "bid",
    bn(650_000),
    bn(3),
    [],
    true,
  );
  assert.deepEqual(Array.from(r.instructions, name), [
    "matchSharedComplement",
    "matchSharedOrder",
  ]);
  assert(account(r.instructions[0], "maker_order").equals(noBid));
  assert(account(r.instructions[0], "level_rent_recipient").equals(maker));
  assert(
    account(r.instructions[0], "market_vault").equals(
      derive("vault", market.toBuffer(), quote.toBuffer()),
    ),
  );
  assert(
    account(r.instructions[0], "asset_vault").equals(s.assetVaultPda(quote)),
  );
  assert(account(r.instructions[1], "maker_order").equals(yesAsk));
  assert(r.remaining.isZero());
  assert.equal(r.stopReason, null, "a complete fill reports no stop reason");
  s.assertSharedTransactionFits(
    new (require("@solana/web3.js").Transaction)().add(...r.instructions),
    owner,
  );
});
test("direct liquidity wins an exact effective-price tie", async () => {
  const f = fixture(true);
  add(f, 1, 400_000, 1, "bid", "no");
  const ask = add(f, 2, 600_000, 1, "ask", "yes");
  const r = await s.buildSharedTrade(
    p,
    f,
    owner,
    "yes",
    "bid",
    bn(600_000),
    bn(1),
    [],
    true,
  );
  assert.deepEqual(Array.from(r.instructions, name), ["matchSharedOrder"]);
  assert(account(r.instructions[0], "maker_order").equals(ask));
});
test("binary sells merge against the other outcome's asks", async () => {
  const f = fixture(true),
    noAsk = add(f, 1, 300_000, 2, "ask", "no");
  // Selling YES at 0.50 or better meets a NO ask at 0.30: effective 0.70.
  const r = await s.buildSharedTrade(
    p,
    f,
    owner,
    "yes",
    "ask",
    bn(500_000),
    bn(2),
    [],
    true,
  );
  assert.deepEqual(Array.from(r.instructions, name), ["matchSharedComplement"]);
  assert(account(r.instructions[0], "maker_order").equals(noAsk));
  assert(r.remaining.isZero());
});
test("a remainder rests only when no liquidity crosses through either book", async () => {
  const f = fixture(true);
  add(f, 1, 400_000, 1, "bid", "no");
  // 0.55 + 0.40 < 1: no complementary cross, so the bid rests.
  const rest = await s.buildSharedTrade(
    p,
    f,
    owner,
    "yes",
    "bid",
    bn(550_000),
    bn(2),
    [],
    true,
  );
  assert.deepEqual(Array.from(rest.instructions, name), ["placeSharedOrder"]);
  assert(rest.remaining.isZero());
  // Four crossing NO bids exceed the three-maker cap: no unsafe remainder.
  const g = fixture(true);
  for (let i = 1; i <= 4; i++) add(g, i, 400_000 + i * 10_000, 1, "bid", "no");
  const capped = await s.buildSharedTrade(
    p,
    g,
    owner,
    "yes",
    "bid",
    bn(700_000),
    bn(5),
    [],
    true,
  );
  assert.equal(capped.fills, 3);
  assert(capped.instructions.every((i) => name(i) === "matchSharedComplement"));
  assert(capped.remaining.eqn(2));
  assert.ok(["maker-limit", "packet-limit"].includes(capped.stopReason));
  s.assertSharedTransactionFits(
    new (require("@solana/web3.js").Transaction)().add(...capped.instructions),
    owner,
  );
});
test("spot books ignore the complement path", async () => {
  const f = fixture();
  add(f, 1, 100, 1, "bid");
  const r = await s.buildSharedTrade(
    p,
    f,
    owner,
    "spot",
    "bid",
    bn(90),
    bn(1),
    [],
    true,
  );
  assert.deepEqual(Array.from(r.instructions, name), ["placeSharedOrder"]);
});

test("best buy price includes the other outcome's bids", () => {
  const f = fixture(true);
  assert.equal(s.bestBuyPrice(f.book, "yes", true), null);
  f.book.bestPrices = [null, bn(620_000), bn(400_000), null];
  // YES: min(direct 0.62, 1 - NO bid 0.40 = 0.60); NO: 1 - YES bid (none) and no NO ask.
  assert(s.bestBuyPrice(f.book, "yes", true).eqn(600_000));
  assert.equal(s.bestBuyPrice(f.book, "no", true), null);
  f.book.bestPrices = [bn(550_000), null, null, bn(500_000)];
  assert(s.bestBuyPrice(f.book, "no", true).eqn(450_000));
  assert(s.bestBuyPrice(f.book, "yes", true) === null);
});

test("with complementary matching disabled the planner keeps direct-only behavior", async () => {
  const f = fixture(true);
  add(f, 1, 400_000, 2, "bid", "no");
  // Off by default: the NO bid is ignored and the YES bid rests as before.
  const r = await s.buildSharedTrade(
    p,
    f,
    owner,
    "yes",
    "bid",
    bn(650_000),
    bn(1),
  );
  assert.deepEqual(Array.from(r.instructions, name), ["placeSharedOrder"]);
  f.book.bestPrices = [null, null, bn(400_000), null];
  assert.equal(s.bestBuyPrice(f.book, "yes"), null);
});

// Club books: same planner, club namespace, club instructions and membership accounts.
const clubKey = key(9),
  clubMarket = key(10);
function clubFixture() {
  const f = fixture(true);
  f.key = s.clubBookPda(market);
  return f;
}
const clubContext = (membersOnly, members = [owner, maker]) => ({
  club: clubKey,
  clubMarket,
  membersOnly,
  members: new Set(members.map((m) => m.toBase58())),
});
test("club trades use club instructions, the club book and both memberships", async () => {
  const f = clubFixture(),
    noBid = add(f, 1, 400_000, 1, "bid", "no"),
    yesAsk = add(f, 2, 620_000, 1, "ask", "yes");
  const r = await s.buildSharedTrade(
    p,
    f,
    owner,
    "yes",
    "bid",
    bn(650_000),
    bn(3),
    [],
    true,
    clubContext(true),
  );
  assert.deepEqual(Array.from(r.instructions, name), [
    "matchClubComplement",
    "matchClubOrder",
    "placeClubOrder",
  ]);
  const [complement, direct, place] = r.instructions;
  assert(account(complement, "maker_order").equals(noBid));
  assert(account(direct, "maker_order").equals(yesAsk));
  for (const i of [complement, direct]) {
    assert(account(i, "book").equals(s.clubBookPda(market)));
    assert(account(i, "club_market").equals(clubMarket));
    assert(account(i, "club_fee_config").equals(s.clubFeeConfigPda()));
    assert(account(i, "taker_member").equals(s.clubMemberPda(clubKey, owner)));
    assert(account(i, "maker_member").equals(s.clubMemberPda(clubKey, maker)));
  }
  assert(account(place, "member").equals(s.clubMemberPda(clubKey, owner)));
  assert(
    account(place, "order").equals(
      s.sharedOrderPda(s.clubBookPda(market), bn(50)),
    ),
  );
});
test("public club markets omit membership accounts", async () => {
  const f = clubFixture();
  add(f, 1, 400_000, 1, "ask", "yes");
  const outsider = key(11);
  const r = await s.buildSharedTrade(
    p,
    f,
    outsider,
    "yes",
    "bid",
    bn(400_000),
    bn(1),
    [],
    true,
    clubContext(false, []),
  );
  assert.equal(name(r.instructions[0]), "matchClubOrder");
  assert(account(r.instructions[0], "taker_member").equals(programId));
  assert(account(r.instructions[0], "maker_member").equals(programId));
});
test("members-only planning stops for outsiders and departed makers", async () => {
  const f = clubFixture();
  add(f, 1, 400_000, 1, "ask", "yes");
  await assert.rejects(
    s.buildSharedTrade(
      p,
      f,
      key(11),
      "yes",
      "bid",
      bn(400_000),
      bn(1),
      [],
      true,
      clubContext(true),
    ),
    /Only club members/,
  );
  await assert.rejects(
    s.buildSharedTrade(
      p,
      f,
      owner,
      "yes",
      "bid",
      bn(400_000),
      bn(1),
      [],
      true,
      clubContext(true, [owner]),
    ),
    /former member/,
  );
});
test("anyone may cancel a departed member's club order, refunding its owner", async () => {
  const f = clubFixture(),
    o = add(f, 1, 400_000, 1, "bid", "yes");
  const stranger = key(12);
  await assert.rejects(
    s.cancelShared(p, f, stranger, o, clubContext(true)),
    /owner/,
  );
  await assert.rejects(
    s.cancelShared(p, f, stranger, o, clubContext(false, [])),
    /owner/,
  );
  const i = await s.cancelShared(p, f, stranger, o, clubContext(true, [owner]));
  assert.equal(name(i), "cancelClubOrder");
  assert(account(i, "canceller").equals(stranger));
  assert(account(i, "owner_member").equals(s.clubMemberPda(clubKey, maker)));
  assert(account(i, "quote_balance").equals(s.assetBalancePda(maker, quote)));
  assert(account(i, "level_rent_recipient").equals(maker));
  assert(s.departedOrder(clubContext(true, [owner]), { owner: maker }));
  assert(!s.departedOrder(clubContext(false, []), { owner: maker }));
});
