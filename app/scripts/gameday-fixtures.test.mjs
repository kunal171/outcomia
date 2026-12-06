import { test } from "node:test";
import assert from "node:assert/strict";
import { loadTypeScript } from "./support/typescript.mjs";
const g = loadTypeScript(
  new URL("../lib/gameday-fixtures.ts", import.meta.url),
);

test("a fixture moves from open to closed, in play and full time", () => {
  const f = { close: 1000, kickoff: 1900 };
  assert.equal(g.fixtureStage(f, 999), "open");
  assert.equal(g.fixtureStage(f, 1000), "closed");
  assert.equal(g.fixtureStage(f, 1899), "closed");
  assert.equal(g.fixtureStage(f, 1900), "in-play");
  assert.equal(g.fixtureStage(f, 1900 + g.MATCH_SECONDS - 1), "in-play");
  assert.equal(g.fixtureStage(f, 1900 + g.MATCH_SECONDS), "full-time");
});

test("every fixture stops trading before kickoff", () => {
  for (const f of g.FIXTURES) assert.ok(f.close < f.kickoff, f.home);
});
