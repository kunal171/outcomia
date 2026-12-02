import { test } from "node:test";
import assert from "node:assert/strict";
import { loadTypeScript } from "./support/typescript.mjs";
const m = loadTypeScript(
  new URL("../lib/market-categories.ts", import.meta.url),
);

test("real market names land in the expected category", () => {
  for (const [name, category] of [
    ["Chelsea to beat Liverpool on 5 December?", "football"],
    ["Will Arsenal beat Tottenham Hotspur on 6 December?", "football"],
    ["How many goals in Arsenal vs Manchester City?", "football"],
    ["Will Bitcoin's CoinGecko daily close be above $62,000?", "crypto"],
    ["SOL price on 20 December", "crypto"],
    ["Will the Fed raise rates in December?", "economy"],
    ["First published US unemployment rate for November", "economy"],
    ["US nonfarm payrolls for November 2026", "economy"],
    ["Which team has the NBA's best record?", "sports"],
    ["Will Verstappen win the Abu Dhabi Grand Prix?", "sports"],
    ["Arsenal to beat Spurs on 6 December?", "football"],
    ["Spurs top the West on 31 December?", "sports"],
    ["Smoke test - release check", "other"],
  ])
    assert.equal(m.categoryOf(name), category, name);
});

test("whole words only, so names don't match by accident", () => {
  assert.equal(m.categoryOf("Solstice festival attendance"), "other");
  assert.equal(m.categoryOf("Will the bethel vote pass?"), "other");
  assert.equal(m.categoryOf("Fedora release date"), "other");
});

test("every category has a label", () => {
  for (const c of m.CATEGORIES) assert.ok(m.CATEGORY_LABELS[c]);
});
