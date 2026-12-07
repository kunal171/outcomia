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

test("the match feed's state wins over the clock", () => {
  const f = { close: 1000, kickoff: 1900 };
  const status = (state) => ({ state, clock: "", home: 0, away: 0 });
  // A late kickoff: still before the match, so trading stays closed.
  assert.equal(g.fixtureStage({ ...f, status: status("pre") }, 2000), "closed");
  assert.equal(g.fixtureStage({ ...f, status: status("pre") }, 999), "open");
  // A long stoppage: still in play past the usual length.
  const late = 1900 + g.MATCH_SECONDS + 600;
  assert.equal(g.fixtureStage({ ...f, status: status("in") }, late), "in-play");
  assert.equal(
    g.fixtureStage({ ...f, status: status("post") }, 1950),
    "full-time",
  );
});

test("an ESPN summary gives the match details", () => {
  const summary = (state, slug = "eng.1") => ({
    header: {
      id: "401879209",
      league: { name: "English Premier League", slug },
      competitions: [
        {
          date: "2026-12-06T16:30Z",
          status: {
            displayClock: "67'",
            type: { state, shortDetail: "67'" },
          },
          competitors: [
            {
              homeAway: "away",
              score: "1",
              team: { displayName: "Arsenal" },
            },
            {
              homeAway: "home",
              score: "2",
              team: {
                displayName: "Tottenham Hotspur",
                logos: [
                  {
                    rel: ["full", "default"],
                    href: "https://a.espncdn.com/i/teamlogos/soccer/500/367.png",
                  },
                  {
                    rel: ["full", "dark"],
                    href: "https://a.espncdn.com/i/teamlogos/soccer/500-dark/367.png",
                  },
                ],
              },
            },
          ],
        },
      ],
    },
  });
  const m = g.espnMatch(summary("in"));
  assert.equal(m.fixtureId, 401879209);
  assert.equal(m.home, "Tottenham Hotspur");
  assert.equal(m.away, "Arsenal");
  assert.equal(m.competition, "Premier League");
  assert.equal(m.kickoff, Date.UTC(2026, 11, 6, 16, 30) / 1000);
  assert.deepEqual(
    { ...m.status },
    { state: "in", clock: "67'", home: 2, away: 1 },
  );
  assert.equal(g.espnMatch(summary("pre")).status.clock, "");
  assert.deepEqual(
    { ...m.logos.home },
    {
      onLight: "https://a.espncdn.com/i/teamlogos/soccer/500/367.png",
      onDark: "https://a.espncdn.com/i/teamlogos/soccer/500-dark/367.png",
    },
  );
  // No crest from the feed (or one from another host): none shown.
  assert.equal(m.logos.away, null);
  const other = summary("in");
  other.header.competitions[0].competitors[1].team.logos = [
    { rel: ["full", "default"], href: "https://example.com/crest.png" },
  ];
  assert.equal(g.espnMatch(other).logos.home, null);
  assert.equal(
    g.espnMatch(summary("pre", "por.1")).competition,
    "English Premier League",
  );
});

test("each pre-match market belongs to one match", () => {
  const addresses = g.MATCH_MARKETS.flatMap((l) =>
    l.markets.map((m) => m.address),
  );
  assert.equal(new Set(addresses).size, addresses.length);
  const ids = g.MATCH_MARKETS.map((l) => l.fixtureId);
  assert.equal(new Set(ids).size, ids.length);
  for (const id of ids) assert.ok(Number.isSafeInteger(id) && id > 0);
});

test("a market finds its match", () => {
  const fixtures = [
    { fixtureId: 1, markets: [{ address: "A", label: "Home to win" }] },
  ];
  assert.equal(g.fixtureFor(fixtures, "A").fixture.fixtureId, 1);
  assert.equal(g.fixtureFor(fixtures, "B"), null);
});

test("a match moves to past matches 3 hours after kickoff, latest first", () => {
  const now = 1_000_000;
  const at = (hoursAgo, fixtureId) => ({
    fixtureId,
    kickoff: now - hoursAgo * 3600,
  });
  const list = [at(30, 1), at(3, 2), at(2.9, 3), at(4, 4), at(-1, 5)];
  assert.equal(g.isPastFixture(at(3, 0), now), true);
  assert.equal(g.isPastFixture(at(2.9, 0), now), false);
  assert.deepEqual(
    g.pastFixtures(list, now).map((f) => f.fixtureId),
    [2, 4, 1],
  );
  // Every match is on exactly one of the two lists.
  const upcoming = list.filter((f) => !g.isPastFixture(f, now));
  assert.equal(upcoming.length + g.pastFixtures(list, now).length, 5);
});
