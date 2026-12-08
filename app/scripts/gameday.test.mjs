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

const tp = loadTypeScript(new URL("../lib/team-pick.ts", import.meta.url));
const plain = (v) => JSON.parse(JSON.stringify(v));

test("team picks: 22 starters, 11 per club with one keeper each", () => {
  assert.equal(tp.DEMO_LINEUPS.length, 22);
  for (const club of ["home", "away"]) {
    const xi = tp.DEMO_LINEUPS.filter((p) => p.club === club);
    assert.equal(xi.length, 11);
    assert.equal(xi.filter((p) => p.position === "GK").length, 1);
  }
  assert.equal(new Set(tp.DEMO_LINEUPS.map((p) => p.id)).size, 22);
});

test("team picks: formation rules, captain and every demo team is legal", () => {
  for (const team of tp.DEMO_POSTED)
    assert.deepEqual(plain(tp.teamIssues(team.players, team.captain)), [], team.name);
  const t1 = tp.DEMO_POSTED[0];
  assert.equal(tp.formationLabel(tp.countPositions(t1.players.map((id) => tp.DEMO_LINEUPS.find((p) => p.id === id)))), "4-4-2");
  assert.deepEqual(plain(tp.teamIssues(t1.players, null).map((i) => i.kind)), ["captain"]);
  assert.deepEqual(plain(tp.teamIssues(t1.players, "away-1").map((i) => i.kind)), ["captain"], "captain must be picked");
  assert.deepEqual(plain(tp.teamIssues([...t1.players.slice(0, 10)], t1.captain).map((i) => i.kind)), ["size"], "10 players, still a legal shape");
  // Two keepers.
  const twoKeepers = [...t1.players.filter((id) => id !== "home-2"), "away-1"];
  assert.ok(tp.teamIssues(twoKeepers, t1.captain).some((i) => i.kind === "position" && i.position === "GK"));
  assert.deepEqual(plain(tp.teamIssues(["nobody"], null)), [{ kind: "unknown" }]);
  assert.deepEqual(plain(tp.teamIssues([t1.players[0], t1.players[0]], null)), [{ kind: "unknown" }]);
});

test("team picks: canAdd keeps room for every position's minimum", () => {
  const byPos = (pos, club = "home") => tp.DEMO_LINEUPS.filter((p) => p.position === pos && p.club === club);
  const keeper = byPos("GK")[0];
  assert.equal(tp.canAdd(["home-1"], tp.DEMO_LINEUPS.find((p) => p.id === "away-1")), false, "one keeper");
  // 5 defenders then a 6th is refused.
  const five = [...byPos("DEF"), byPos("DEF", "away")[0]].map((p) => p.id);
  assert.equal(tp.canAdd(five, byPos("DEF", "away")[1]), false);
  // 4 forwards would leave no room: max 3.
  const fwd = [...byPos("FWD"), byPos("FWD", "away")[0]].map((p) => p.id);
  assert.equal(tp.canAdd(fwd.slice(0, 3), byPos("FWD", "away")[0]), false);
  // Ten outfielders and no keeper: only a keeper fits.
  const ten = [...byPos("DEF").map((p) => p.id), ...byPos("MID").map((p) => p.id), ...byPos("FWD").map((p) => p.id)];
  assert.equal(ten.length, 10);
  assert.equal(tp.canAdd(ten, byPos("MID", "away")[0]), false);
  assert.equal(tp.canAdd(ten, keeper), true);
});

test("team picks: points from the demo match, captain double, clean sheets at full time", () => {
  const p = (id) => tp.DEMO_LINEUPS.find((x) => x.id === id);
  // Nova striker: played 1 + goal 4 = 5.
  assert.equal(tp.playerPoints(p("home-9"), tp.DEMO_EVENTS, 90), 5);
  // Nova defender #4 scored at 77′: 1 + 6, no clean sheet (Vertex scored).
  assert.equal(tp.playerPoints(p("home-4"), tp.DEMO_EVENTS, 90), 7);
  assert.equal(tp.playerPoints(p("home-4"), tp.DEMO_EVENTS, 60), 1, "goal not yet scored");
  // Vertex keeper: 1 + 2 saves.
  assert.equal(tp.playerPoints(p("away-1"), tp.DEMO_EVENTS, 90), 3);
  // Booked defender.
  assert.equal(tp.playerPoints(p("away-4"), tp.DEMO_EVENTS, 90), 0);
  const team = tp.DEMO_POSTED[0];
  const plain = tp.teamPoints(team.players, null, tp.DEMO_EVENTS, 90);
  const captained = tp.teamPoints(team.players, team.captain, tp.DEMO_EVENTS, 90);
  assert.equal(captained - plain, tp.playerPoints(p(team.captain), tp.DEMO_EVENTS, 90));
  // A clean sheet: no goals against.
  const quiet = [{ minute: 10, kind: "goal", player: "home-9" }];
  assert.equal(tp.playerPoints(p("home-2"), quiet, 90), 1 + tp.POINTS.cleanSheet.DEF);
  assert.equal(tp.playerPoints(p("home-2"), quiet, 89), 1);
});


test("matchday scoring uses complete snapshots and applies clean sheets at full time", async () => {
  const { scoreMatch, lineupScore } = await import("../lib/gameday-scoring.ts");
  const [keeper, defender] = tp.DEMO_LINEUPS;
  const snapshot = {
    state: "live",
    home: 2,
    away: 0,
    players: [
      { id: keeper.id, played: true, goals: 0, assists: 0, saves: 3, yellow: 0, red: 0 },
      { id: defender.id, played: true, goals: 1, assists: 0, saves: 0, yellow: 1, red: 0 },
    ],
  };
  const starters = [keeper, defender];
  const team = { players: [keeper.id, defender.id], captain: defender.id };
  assert.equal(lineupScore(team, scoreMatch(snapshot, starters)), 16);
  assert.equal(lineupScore(team, scoreMatch({ ...snapshot, state: "final" }, starters)), 28);
  assert.throws(() => scoreMatch({ ...snapshot, home: 0 }, starters), /exceed/);
  assert.throws(() => scoreMatch({ ...snapshot, players: [snapshot.players[0], snapshot.players[0]] }, starters), /duplicate/);
});
