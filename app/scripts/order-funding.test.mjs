import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { BN } = require("@anchor-lang/core");
// maxOrderCost is pure; load only it to avoid wallet and RPC imports.
import { readFileSync } from "node:fs";
import ts from "typescript";
const src = readFileSync(new URL("../lib/order-funding.ts", import.meta.url), "utf8");
const fn = src.slice(src.indexOf("export function maxBuyCost"), src.indexOf("/** What an order needs on top"));
const js = ts.transpileModule(fn.replace("export ", ""), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
const maxBuyCost = new Function("BN", `${js}; return maxBuyCost;`)(BN);
const usdc = (x) => new BN(Math.round(x * 1e6));

test("a buy locks at most its limit plus the fee", () => {
  const cost = maxBuyCost({ price: usdc(0.43), quantity: new BN(355), feeBps: 100 });
  // 0.43 × 355 = 152.65; 1% fee = 1.5265 → 154.1765
  assert.equal(cost.toString(), usdc(154.1765).toString());
});

test("the fee rounds up and a zero fee adds nothing", () => {
  assert.equal(maxBuyCost({ price: new BN(3), quantity: new BN(1), feeBps: 1 }).toString(), "4");
  assert.equal(maxBuyCost({ price: new BN(3), quantity: new BN(1), feeBps: 0 }).toString(), "3");
});

test("a sponsored buy covers separate fee rounding across makers", () => {
  const order = { price: new BN(300), quantity: new BN(3), feeBps: 10, maxFills: 3 };
  // Three one-contract fills pay one atom each, even though the combined fee rounds to one.
  assert.equal(maxBuyCost(order).toString(), "903");
  assert.equal(maxBuyCost({ ...order, quantity: new BN(2) }).toString(), "602");
  assert.equal(maxBuyCost({ ...order, price: new BN(1_000) }).toString(), "3003");
  assert.equal(maxBuyCost({ ...order, feeBps: 0 }).toString(), "900");
});

// The funding decisions and the wallet read, with the real module.
import { loadTypeScript } from "./support/typescript.mjs";
const funding = loadTypeScript(new URL("../lib/order-funding.ts", import.meta.url));
const { PublicKey } = require("@solana/web3.js");
const { AccountLayout } = require("@solana/spl-token");

test("a free balance that covers the order needs no deposit and no wallet funds", () => {
  const gap = funding.fundingGap(usdc(2.75), usdc(20.56), new BN(0));
  assert.equal(gap.deposit.toString(), "0");
  assert.equal(gap.walletShort.toString(), "0");
});

test("the deposit is only the gap, and the wallet is short only by what it lacks", () => {
  const covered = funding.fundingGap(usdc(10), usdc(4), usdc(7));
  assert.equal(covered.deposit.toString(), usdc(6).toString());
  assert.equal(covered.walletShort.toString(), "0");
  const short = funding.fundingGap(usdc(10), usdc(4), usdc(1));
  assert.equal(short.deposit.toString(), usdc(6).toString());
  assert.equal(short.walletShort.toString(), usdc(5).toString());
});

test("wallet tokens: a missing account is 0, a failed read is an error, not 0", async () => {
  const address = PublicKey.unique();
  assert.equal(
    (await funding.walletTokenAmount({ getAccountInfo: async () => null }, address)).toString(),
    "0",
  );
  const data = Buffer.alloc(AccountLayout.span);
  AccountLayout.encode(
    {
      mint: PublicKey.unique(), owner: PublicKey.unique(), amount: 20_560_000n,
      delegateOption: 0, delegate: PublicKey.default, state: 1, isNativeOption: 0,
      isNative: 0n, delegatedAmount: 0n, closeAuthorityOption: 0, closeAuthority: PublicKey.default,
    },
    data,
  );
  assert.equal(
    (await funding.walletTokenAmount({ getAccountInfo: async () => ({ data }) }, address)).toString(),
    "20560000",
  );
  await assert.rejects(
    funding.walletTokenAmount({ getAccountInfo: async () => { throw new Error("429 Too Many Requests"); } }, address),
    /429/,
  );
});
