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
    ["Will the Fed raise rates in December?", "finance"],
    ["First published US unemployment rate for November", "finance"],
    ["US nonfarm payrolls for November 2026", "finance"],
    ["Which team has the NBA's best record?", "sports"],
    ["Will Verstappen win the Abu Dhabi Grand Prix?", "sports"],
    ["Arsenal to beat Spurs on 6 December?", "football"],
    ["Spurs top the West on 31 December?", "sports"],
    ["Abu Dhabi GP winner, 6 December", "sports"],
    ["JUP above $0.50 on 31 December?", "crypto"],
    ["BONK above $0.00003 on 31 December?", "crypto"],
    ["Gold above $3,000 by year end?", "finance"],
    ["Will the S&P 500 close the year higher?", "finance"],
    ["Will Trump win the 2028 presidential election?", "politics"],
    ["UK general election before 2027?", "politics"],
    ["SpaceX Starship reaches orbit in 2026?", "science"],
    ["Will OpenAI release GPT-6 before July?", "science"],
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
  for (const c of m.TOPICS) assert.ok(m.TOPIC_LABELS[c]);
});

test("topics put every sport under sports", () => {
  assert.equal(m.topicOf("Arsenal to beat Spurs on 6 December?"), "sports");
  assert.equal(m.topicOf("Spurs top the West on 31 December?"), "sports");
  assert.equal(m.topicOf("SOL price on 20 December"), "crypto");
  assert.equal(m.topicOf("Smoke test - release check"), "other");
  for (const c of m.CATEGORIES)
    assert.ok(m.TOPICS.includes(c === "football" ? "sports" : c), c);
});
