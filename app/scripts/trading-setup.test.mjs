// The real planner and Anchor encoder, without a wallet or network.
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
const s = loadTypeScript(new URL("../lib/trading-setup.ts", import.meta.url));
const p = new Program(idl, {
  connection: new Connection("http://127.0.0.1:8899"),
});
const TOKEN = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const key = (n) => new PublicKey(Buffer.alloc(32, n));
const owner = key(1),
  market = key(3);
const info = (program) => ({ owner: program, lamports: 1, data: "" });
const none = (accounts) => accounts.map(() => null);
const names = (tx) =>
  Array.from(tx.instructions, (ix) => p.coder.instruction.decode(ix.data).name);
const plan = async (target, infos) => {
  const accounts = s.setupAccounts(owner, target);
  const missing = s.missingAccounts(
    p.programId,
    accounts,
    infos ?? none(accounts),
  );
  return { missing, ...(await s.buildSetup(p, owner, target, missing)) };
};

for (const [kind, instruction] of [
  ["binary", "initializePredictionPosition"],
  ["club", "initializeClubPosition"],
  ["multi", "initializeMultiOutcomePosition"],
  ["club-multi", "initializeClubMultiOutcomePosition"],
])
  test(`${kind}: balance and position are created in one transaction`, async () => {
    const r = await plan({ mints: [key(4)], position: { kind, market } });
    assert.deepEqual(names(r.transaction), [
      instruction,
      "initializeAssetBalance",
    ]);
    assert.equal(r.omitted, 0);
    // Only the connected wallet signs and pays.
    for (const ix of r.transaction.instructions)
      for (const account of ix.keys)
        assert.equal(account.isSigner, account.pubkey.equals(owner));
  });

test("spot: both token balances, no position", async () => {
  const r = await plan({ mints: [key(4), key(5)] });
  assert.deepEqual(names(r.transaction), [
    "initializeAssetBalance",
    "initializeAssetBalance",
  ]);
});

test("only missing accounts are created, and nothing when all exist", async () => {
  const target = { mints: [key(4)], position: { kind: "binary", market } };
  const [b, v] = [info(p.programId), info(TOKEN)];
  let r = await plan(target, [b, v, null]);
  assert.deepEqual(names(r.transaction), ["initializePredictionPosition"]);
  r = await plan(target, [null, v, b]);
  assert.deepEqual(names(r.transaction), ["initializeAssetBalance"]);
  assert.deepEqual(
    Array.from(r.missing, (a) => a.kind),
    ["balance"],
  );
  r = await plan(target, [b, v, b]);
  assert.equal(r.missing.length, 0);
  assert.equal(r.transaction.instructions.length, 0);
});

test("lamports sent to an address beforehand do not count as initialized", async () => {
  const system = info(PublicKey.default);
  const r = await plan(
    { mints: [key(4)], position: { kind: "binary", market } },
    [system, info(TOKEN), system],
  );
  assert.equal(r.transaction.instructions.length, 2);
});

test("a repeated mint is created once", async () => {
  const r = await plan({ mints: [key(4), key(4)] });
  assert.equal(r.transaction.instructions.length, 1);
});

test("the wallet limit fits one transaction and overflow keeps the position", async () => {
  const mints = (n) => Array.from({ length: n }, (_, i) => key(20 + i));
  const full = await plan({ mints: mints(s.MAX_SETUP_BALANCES) });
  assert.equal(full.omitted, 0);
  const over = await plan({
    mints: mints(12),
    position: { kind: "multi", market },
  });
  assert.ok(over.omitted > 0);
  assert.equal(names(over.transaction)[0], "initializeMultiOutcomePosition");
  over.transaction.feePayer = owner;
  over.transaction.recentBlockhash = PublicKey.default.toBase58();
  over.transaction.serialize({
    requireAllSignatures: false,
    verifySignatures: false,
  });
});

test("declared sizes match the program, so the shown rent is exact", () => {
  const [balance, vault, position] = s.setupAccounts(owner, {
    mints: [key(4)],
    position: { kind: "binary", market },
  });
  assert.equal(balance.space, p.account.assetBalance.size);
  assert.equal(vault.space, 165);
  assert.equal(position.space, p.account.predictionPosition.size);
  const [multi] = s.setupAccounts(owner, {
    mints: [],
    position: { kind: "multi", market },
  });
  assert.equal(multi.space, p.account.multiOutcomePosition.size);
});

test("the wallet page offers collateral to a new wallet, then held tokens", () => {
  const row = (n, extra = {}) => ({
    mint: key(n),
    tokenProgram: TOKEN,
    symbol: `T${n}`,
    wallet: new BN(1),
    available: new BN(0),
    inOrders: new BN(0),
    ...extra,
  });
  const picked = (rows) =>
    Array.from(s.walletSetupAssets(rows), (a) => a.symbol);
  const collateral = ["outcomia-tUSDC", "USDC"];
  assert.deepEqual(picked([]), collateral);
  assert.deepEqual(
    picked([
      row(7),
      row(8, { wallet: new BN(0) }),
      row(9, { tokenProgram: key(99) }),
      row(10, { inOrders: new BN(1) }),
      row(11, { available: new BN(1) }),
      row(12, {
        mint: new PublicKey("4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU"),
      }),
    ]),
    [...collateral, "T7"],
  );
  assert.equal(
    picked(Array.from({ length: 9 }, (_, i) => row(30 + i))).length,
    s.MAX_SETUP_BALANCES,
  );
});
