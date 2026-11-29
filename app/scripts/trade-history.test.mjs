// Fills of one order become one trade; different orders never merge.
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadTypeScript } from "./support/typescript.mjs";
const { tradesFromFills, tradeHref } = loadTypeScript(
  new URL("../lib/trade-history.ts", import.meta.url),
);
const fill = (over) => ({
  signature: "s1",
  blockTime: "1",
  market: "m",
  kind: "MULTI",
  title: "T",
  mint: "x",
  outcome: "1",
  outcomeLabel: "Red",
  role: "taker",
  contracts: "4",
  price: "770000",
  ...over,
});
test("fills of one order add up, in order", () => {
  const rows = tradesFromFills([
    fill(),
    fill({ contracts: "2" }),
    fill({ contracts: "5" }),
    fill({ signature: "s0", contracts: "-18446744073709551615" }),
  ]);
  assert.equal(rows.length, 2);
  assert.equal(String(rows[0].quantity), "11");
  assert.equal(rows[0].bought, true);
  assert.equal(String(rows[1].quantity), "18446744073709551615");
  assert.equal(rows[1].bought, false);
});
test("a different price, outcome, side, role or market stays separate", () => {
  const rows = tradesFromFills([
    fill(),
    fill({ price: "1" }),
    fill({ outcome: "2" }),
    fill({ contracts: "-4" }),
    fill({ role: "maker" }),
    fill({ market: "n" }),
  ]);
  assert.equal(rows.length, 6);
  assert.equal(tradesFromFills([]).length, 0);
});
test("each market kind links to its own page", () => {
  assert.equal(
    tradeHref({ kind: "MULTI", market: "m" }),
    "/predictions/multi/m",
  );
  assert.equal(tradeHref({ kind: "SPOT", market: "m" }), "/markets/m");
  assert.equal(tradeHref({ kind: "BINARY", market: "m" }), "/predictions/m");
});
