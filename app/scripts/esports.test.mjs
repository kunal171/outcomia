import { test } from "node:test";
import assert from "node:assert/strict";
import { loadTypeScript } from "./support/typescript.mjs";
const e = loadTypeScript(new URL("../lib/esports.ts", import.meta.url));
// The module runs in another realm; copy values before deep comparisons.
const plain = (v) => JSON.parse(JSON.stringify(v));

test("each demo round adds one to its winner, and the loop restarts", () => {
  e.ARENA_ROUNDS.forEach((round, i) => {
    const [w, r] = e.arenaScoreBefore(i);
    assert.deepEqual(
      plain(e.arenaScoreBefore(i + 1)),
      round.winner === "wolves" ? [w + 1, r] : [w, r + 1],
    );
  });
  const last = e.ARENA_ROUNDS.length - 1;
  assert.deepEqual(plain(e.nextArenaStep(last, "win")), {
    round: 0,
    phase: "buy",
  });
  assert.deepEqual(plain(e.nextArenaStep(0, "buy")), {
    round: 0,
    phase: "lock",
  });
});

test("every demo round is a real round: the loser is wiped out, the winner is not", () => {
  for (const round of e.ARENA_ROUNDS) {
    const alive = {
      wolves: new Set([0, 1, 2, 3, 4]),
      ravens: new Set([0, 1, 2, 3, 4]),
    };
    for (const kill of round.kills) {
      const victims = e.other(kill.by);
      assert(
        alive[kill.by].has(kill.killer),
        `round ${round.round}: dead killer`,
      );
      assert(
        alive[victims].has(kill.victim),
        `round ${round.round}: victim twice`,
      );
      alive[victims].delete(kill.victim);
    }
    assert.equal(alive[e.other(round.winner)].size, 0, `round ${round.round}`);
    assert(alive[round.winner].size > 0, `round ${round.round}`);
    assert.deepEqual(
      plain(e.survivors(round, round.winner)),
      [...alive[round.winner]].sort(),
    );
    if (round.question.kind === "teams")
      assert.equal(round.question.answer in e.DEMO_TEAMS, true);
  }
  // "Who gets the first elimination?" is answered by the first kill.
  for (const round of e.ARENA_ROUNDS)
    if (round.question.text === "Who gets the first elimination?")
      assert.equal(round.question.answer, round.kills[0].by);
});

test("players move inside the minimap", () => {
  const { x, y, w, h } = e.MAP_BOX;
  for (const site of ["A", "B"])
    for (const team of ["wolves", "ravens"])
      for (let i = 0; i < 5; i++) {
        const nums = e
          .playerPath(team, i, site)
          .d.match(/-?[\d.]+/g)
          .map(Number);
        for (let j = 0; j < nums.length; j += 2) {
          assert(nums[j] >= x && nums[j] <= x + w, `${team} ${i} ${site} x`);
          assert(
            nums[j + 1] >= y && nums[j + 1] <= y + h,
            `${team} ${i} ${site} y`,
          );
        }
      }
});

test("series markets lock before their map and settle after it", () => {
  for (const m of e.SERIES_MARKETS) {
    assert(m.lock < m.settle && m.lock >= 1 && m.settle <= 4);
    assert.equal(e.seriesState(m, 0), "open");
    assert.equal(e.seriesState(m, m.lock), "locked");
    assert.equal(e.seriesState(m, m.settle), "settled");
  }
  const score = e.SERIES_SCORE.at(-1);
  assert.equal(Math.max(...score), 2);
  assert.equal(e.SERIES_SCORE.length, e.SERIES_STAGES.length);
});

test("bracket winners come from the round before", () => {
  let field = e.BRACKET_TEAMS.map((_, i) => i);
  for (const winners of e.BRACKET_WINNERS) {
    assert.equal(winners.length, field.length / 2);
    winners.forEach((team, m) =>
      assert([field[2 * m], field[2 * m + 1]].includes(team)),
    );
    field = [...winners];
  }
  assert.equal(field.length, 1);
});

test("every game has a known genre, art and three markets", () => {
  const keys = new Set();
  for (const g of e.ESPORTS_GAMES) {
    assert(g.genre in e.GENRE_LABELS);
    assert.equal(g.markets.length, 3);
    assert(!keys.has(g.key));
    keys.add(g.key);
  }
});

test("the aim trainer speeds up over the round and caps streak points", () => {
  assert(e.targetLife(0) > e.targetLife(e.AIM_ROUND_MS));
  assert(e.spawnGap(0) > e.spawnGap(e.AIM_ROUND_MS));
  assert.equal(e.targetLife(e.AIM_ROUND_MS * 2), e.targetLife(e.AIM_ROUND_MS));
  assert(e.targetLife(e.AIM_ROUND_MS) >= 800, "targets stay hittable");
  assert.equal(e.hitPoints(0), 100);
  assert.equal(e.hitPoints(3), 160);
  assert.equal(e.hitPoints(50), e.hitPoints(10));
});

test("tracking: the target stays on screen and the hit test uses the radius", () => {
  for (let ms = 0; ms <= e.TRACK_ROUND_MS; ms += 37) {
    const p = e.trackPoint(ms);
    assert.ok(p.x > 5 && p.x < 95 && p.y > 15 && p.y < 90, `${ms}: ${p.x},${p.y}`);
  }
  const target = { x: 50, y: 50 };
  assert.equal(e.onTrack(50, 50, target, 800, 500), true);
  // Radius 7% of 500 = 35 px; 30 px right is on, 40 px is off.
  assert.equal(e.onTrack(50 + (30 / 800) * 100, 50, target, 800, 500), true);
  assert.equal(e.onTrack(50 + (40 / 800) * 100, 50, target, 800, 500), false);
});

test("reaction: waits 1.2 to 3.5 s and rates the average", () => {
  assert.equal(e.reactionDelay(0), 1200);
  assert.equal(e.reactionDelay(1), 3500);
  assert.deepEqual([180, 230, 300, 400].map(e.reactionRating), ["elite", "fast", "good", "slow"]);
});
