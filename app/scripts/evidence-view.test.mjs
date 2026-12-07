/** Evidence documents as people read them: the shapes the devnet scripts
 * and the GameDay live bot publish, and anything else as labelled rows. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadTypeScript } from "./support/typescript.mjs";

const ev = loadTypeScript(new URL("../lib/evidence-view.ts", import.meta.url));
// Results come from the vm context; compare them as plain data.
const view = (doc) =>
  JSON.parse(JSON.stringify(ev.describeEvidence(JSON.stringify(doc))));
const AR = "ar://qQ3kM2HlYZZpmbIP6rKaliDFb_jY0XMYzHEJJLGupGc";

test("a GameDay live result reads as a score, goals and decided markets", () => {
  const v = view({
    fixture: 401879209,
    observedAt: "2026-12-06T17:09:10.836Z",
    source:
      "https://site.api.espn.com/apis/site/v2/sports/soccer/all/summary?event=401879209",
    regulationScore: { home: 1, away: 0 },
    goalOrder: ["home"],
    decisions: [
      {
        market: "HvU4",
        slug: "goal-1-home",
        outcome: "yes",
        correction: false,
      },
      { market: "3KHZ", slug: "goal-1-away", outcome: "no", correction: false },
    ],
    response: {
      response: [
        {
          fixture: {
            id: 401879209,
            date: "2026-12-06T16:30Z",
            status: { short: "1H", long: "First Half", elapsed: 38 },
          },
          league: { name: "English Premier League" },
          teams: {
            home: { id: 367, name: "Tottenham Hotspur" },
            away: { id: 359, name: "Arsenal" },
          },
          goals: { home: 1, away: 0 },
          events: [
            {
              team: { id: 367 },
              time: { elapsed: 37, extra: null },
              type: "Goal",
              detail: "Normal Goal",
            },
            {
              team: { id: 359 },
              time: { elapsed: 45, extra: 2 },
              type: "Card",
              detail: "Yellow Card",
            },
          ],
        },
      ],
    },
  });
  assert.equal(v.kind, "live");
  assert.equal(v.home, "Tottenham Hotspur");
  assert.deepEqual(v.score, { home: 1, away: 0 });
  assert.equal(v.status, "First Half");
  assert.equal(v.minute, 38);
  assert.deepEqual(v.goals, [{ minute: "37'", side: "home", detail: null }]);
  assert.deepEqual(
    v.decisions.map((d) => [d.slug, d.outcome]),
    [
      ["goal-1-home", "yes"],
      ["goal-1-away", "no"],
    ],
  );
  assert.equal(v.source.label, "site.api.espn.com");
});

test("live market slugs name what each market is on", () => {
  const s = (slug) => JSON.parse(JSON.stringify(ev.liveSlug(slug)));
  assert.deepEqual(s("goal-1-away"), { type: "first", side: "away" });
  assert.deepEqual(s("goal-3-home-1-1"), {
    type: "next",
    side: "home",
    n: 3,
    score: "1-1",
  });
  assert.deepEqual(s("goal-2-away"), { type: "nth", side: "away", n: 2 });
  assert.deepEqual(s("goals-3"), { type: "total", n: 3 });
  assert.equal(ev.liveSlug("winner"), null);
});

test("a withdrawal note lists the markets it settled Invalid", () => {
  const v = view({
    fixture: 401879209,
    observedAt: "2026-12-06T16:34:00.000Z",
    note: "Withdrawn with no contracts issued.",
    markets: [{ market: "Abc1", slug: "goals-2" }],
  });
  assert.equal(v.kind, "withdrawn");
  assert.equal(v.note, "Withdrawn with no contracts issued.");
  assert.deepEqual(v.markets, [{ market: "Abc1", slug: "goals-2" }]);
});

test("a price settlement reads as the price against the strike", () => {
  const v = view({
    market: "J5mo",
    kind: "binary",
    outcome: "no",
    rules: AR,
    request:
      "https://api.coingecko.com/api/v3/coins/bitcoin/market_chart/range?vs_currency=usd&from=1&to=2",
    point: { timestamp: 1796472000, priceUsd: "43379.14290815659" },
    strikeUsd: "52200",
    comparator: "above",
    retrievedAt: "2026-12-05T12:17:06.473Z",
    sources: [{ url: "https://api.coingecko.com/api/v3/x", sha256: "ab" }],
  });
  assert.equal(v.kind, "price");
  assert.equal(v.asset, "Bitcoin");
  assert.equal(v.price, "43379.14290815659");
  assert.equal(v.strike, "52200");
  assert.equal(v.comparator, "above");
  assert.equal(v.outcome, "no");
  assert.equal(v.at, 1796472000);
  assert.equal(
    v.rules.href,
    "https://arweave.net/qQ3kM2HlYZZpmbIP6rKaliDFb_jY0XMYzHEJJLGupGc",
  );
  assert.equal(v.sources.length, 1);
});

test("a written result keeps its sources and notes", () => {
  const v = view({
    market: "EJgG",
    kind: "binary",
    outcome: "no",
    result: "Arsenal 2-2 Manchester City.",
    playedAt: "2026-11-29T16:30:00Z",
    sources: [
      "https://www.espn.co.uk/football/report/_/gameId/401878753",
      "javascript:alert(1)",
      "http://example.com/plain",
    ],
    observedAt: "2026-12-01",
    dateNote: "The match was moved to 29 November.",
  });
  assert.equal(v.kind, "result");
  assert.equal(v.result, "Arsenal 2-2 Manchester City.");
  // Only https and ar:// references become links.
  assert.deepEqual(v.sources, [
    {
      href: "https://www.espn.co.uk/football/report/_/gameId/401878753",
      label: "espn.co.uk",
    },
  ]);
  assert.deepEqual(v.notes, [
    { label: "Date note", value: "The match was moved to 29 November." },
  ]);
});

test("other JSON becomes labelled rows, never raw text", () => {
  const v = view({
    checkedBy: "resolver",
    final_score: { home: 2, away: 1 },
    links: ["https://example.org/a", AR],
    empty: null,
  });
  assert.equal(v.kind, "generic");
  assert.deepEqual(v.rows, [
    { label: "Checked by", value: "resolver" },
    {
      label: "Final score",
      value: [
        { label: "Home", value: "2" },
        { label: "Away", value: "1" },
      ],
    },
    {
      label: "Links",
      value: { href: "https://example.org/a", label: "example.org" },
    },
    {
      label: "Links",
      value: {
        href: "https://arweave.net/qQ3kM2HlYZZpmbIP6rKaliDFb_jY0XMYzHEJJLGupGc",
        label: AR,
      },
    },
  ]);
  assert.equal(ev.describeEvidence(null), null);
  assert.equal(ev.describeEvidence("not json"), null);
});
