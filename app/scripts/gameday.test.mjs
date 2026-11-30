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

test("each demo goal adds one to its scorer, and the loop starts again at 0–0", () => {
  g.DEMO_SCENES.forEach((scene, i) => {
    const [home, away] = g.scoreBefore(i);
    assert.deepEqual(
      [...scene.score],
      scene.scorer === "home" ? [home + 1, away] : [home, away + 1],
    );
    assert(scene.questions.length > 0);
  });
  assert.deepEqual([...g.scoreBefore(0)], [0, 0]);
});

test("every scene locks its questions before the next shot", () => {
  let step = { scene: 0, phase: "lock" };
  const seen = [];
  for (let i = 0; i < g.DEMO_SCENES.length * g.DEMO_PHASES.length; i++) {
    seen.push(`${step.scene}:${step.phase}`);
    step = g.nextDemoStep(step.scene, step.phase);
  }
  assert.equal(new Set(seen).size, seen.length);
  assert.deepEqual({ ...step }, { scene: 0, phase: "lock" });
  assert.equal(seen[seen.indexOf("0:ask") + 1], "1:lock");
  assert.equal(seen[seen.indexOf("1:lock") + 1], "1:shot");
});
