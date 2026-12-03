// Recently listed markets, reused so a market page can render its header at once.
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadTypeScript } from "./support/typescript.mjs";

const fresh = () =>
  loadTypeScript(new URL("../lib/market-cache.ts", import.meta.url));
const row = (id, extra = {}) => ({
  address: { toBase58: () => id },
  market: { id },
  metadata: null,
  ...extra,
});

test("a listed market is found by address until the TTL passes", () => {
  const m = fresh();
  m.rememberMarkets([row("A"), row("B")], 1_000);
  assert.equal(m.recentMarket("A", 1_000).market.id, "A");
  assert.equal(m.recentMarket("B", 1_000 + m.MARKET_CACHE_TTL_MS - 1).market.id, "B");
  assert.equal(m.recentMarket("A", 1_000 + m.MARKET_CACHE_TTL_MS), null);
});

test("an unknown address is a miss", () => {
  const m = fresh();
  m.rememberMarkets([row("A")], 0);
  assert.equal(m.recentMarket("Z", 0), null);
});

test("the cache keeps at most the cap, dropping the oldest entries", () => {
  const m = fresh();
  const many = Array.from({ length: m.MARKET_CACHE_LIMIT + 5 }, (_, i) =>
    row(`M${i}`),
  );
  m.rememberMarkets(many, 0);
  assert.equal(m.recentMarket("M0", 0), null);
  assert.equal(m.recentMarket("M4", 0), null);
  assert.ok(m.recentMarket("M5", 0));
  assert.ok(m.recentMarket(`M${m.MARKET_CACHE_LIMIT + 4}`, 0));
});

test("remembering again refreshes the entry and its time", () => {
  const m = fresh();
  m.rememberMarkets([row("A", { market: { id: "old" } })], 0);
  m.rememberMarkets([row("A", { market: { id: "new" } })], 50_000);
  assert.equal(m.recentMarket("A", 50_000 + m.MARKET_CACHE_TTL_MS - 1).market.id, "new");
});

test("stored rows are copies: changing the input later changes nothing", () => {
  const m = fresh();
  const input = [row("A")];
  m.rememberMarkets(input, 0);
  input[0] = row("A", { market: { id: "swapped" } });
  input.length = 0;
  assert.equal(m.recentMarket("A", 0).market.id, "A");
  const hit = m.recentMarket("A", 0);
  assert.ok(Object.isFrozen(hit));
});

test("forgetting clears everything (used when the network changes)", () => {
  const m = fresh();
  m.rememberMarkets([row("A")], 0);
  m.forgetMarkets();
  assert.equal(m.recentMarket("A", 0), null);
});
