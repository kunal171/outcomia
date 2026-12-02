import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { BN } = require("@anchor-lang/core");
// maxOrderCost is pure; load only it to avoid wallet and RPC imports.
import { readFileSync } from "node:fs";
import ts from "typescript";
const src = readFileSync(new URL("../lib/order-funding.ts", import.meta.url), "utf8");
const fn = src.slice(src.indexOf("export function maxBuyCost"), src.indexOf("/** The deposit that brings"));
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
