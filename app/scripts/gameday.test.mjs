import { test } from "node:test";
import assert from "node:assert/strict";
import { loadTypeScript } from "./support/typescript.mjs";
const g = loadTypeScript(new URL("../lib/gameday.ts", import.meta.url));

test("every window locks before the part of the match it predicts ends", () => {
  for (const w of g.MATCH_WINDOWS) {
    assert(w.lock < w.end && w.lock >= g.CLOCK_START && w.end <= g.CLOCK_END);
    assert.equal(g.windowState(w, w.lock - 1), "open");
    assert.equal(g.windowState(w, w.lock), "locked");
    assert.equal(g.windowState(w, w.end - 1), "locked");
    assert.equal(g.windowState(w, w.end), "ended");
  }
});

test("the clock stays on its track", () => {
  assert.equal(g.clockPercent(g.CLOCK_START), 0);
  assert.equal(g.clockPercent(g.CLOCK_END), 100);
  assert.equal(g.clockPercent(-999), 0);
  assert.equal(g.clockPercent(999), 100);
});
