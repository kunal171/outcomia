import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { query } from "./support/gameday/database.mjs";
import {
  confirmedStarters,
  footballFeed,
  scheduledFixture,
} from "./support/gameday/football.mjs";
import {
  kickoffDocument,
  resultDocument,
} from "./support/gameday/documents.mjs";
import { publishArchive, queueArchives } from "./support/gameday/archives.mjs";
import { discoverFixtures, openLineups } from "./support/gameday/lineups.mjs";

const sides = { homeId: 101, awayId: 202 };
const positions = ["G", "D", "D", "D", "D", "M", "M", "M", "F", "F", "F"];
const teams = [sides.homeId, sides.awayId].map((id) => ({
  team: { id },
  startXI: positions.map((pos, index) => ({
    player: {
      id: id * 100 + index,
      name: `Player ${index}`,
      number: index + 1,
      pos,
    },
  })),
}));
const starters = confirmedStarters(teams, sides);
const kickoff = new Date("2026-12-08T18:00:00Z").toISOString();
const fixture = {
  id: "af-1",
  title: "Home v Away",
  kickoff,
  starters,
  paired: true,
  revision: 1,
  paidAddress: null,
  paidRulesUri: null,
  score: {
    state: "final",
    home: 1,
    away: 0,
    points: Object.fromEntries(starters.map(({ id }) => [id, 2])),
  },
};

function feedRow(timestamp, status = "NS") {
  return {
    fixture: { id: 1, timestamp, status: { short: status } },
    league: { id: 39, name: "Premier League" },
    teams: {
      home: { id: sides.homeId, name: "Home" },
      away: { id: sides.awayId, name: "Away" },
    },
  };
}

test("a fixture needs a supported league and two valid starting XIs", () => {
  assert.equal(scheduledFixture(feedRow(1790000000), new Set()), null);
  assert.equal(
    scheduledFixture(feedRow(1790000000, "PST"), new Set([39])).scheduled,
    false,
  );
  assert.deepEqual(confirmedStarters([...teams].reverse(), sides), starters);
  assert.equal(new Set(starters.map(({ id }) => id)).size, 22);
  assert.equal(confirmedStarters(teams.slice(1), sides), null);
  assert.equal(confirmedStarters(teams, { ...sides, awayId: 999 }), null);
  const changed = structuredClone(teams);
  changed[1].startXI[1].player.id = changed[0].startXI[0].player.id;
  assert.equal(confirmedStarters(changed, sides), null);
  changed[1].startXI[1].player.pos = "toString";
  assert.equal(confirmedStarters(changed, sides), null);
});

test("feed rejects errors even when API-Football returns HTTP 200", async () => {
  assert.throws(
    () =>
      footballFeed({
        API_FOOTBALL_KEY: "test",
        API_FOOTBALL_HOST: "unknown.test",
      }),
    /supported/,
  );
  const read = footballFeed(
    { API_FOOTBALL_KEY: "test" },
    async (url, options) => {
      assert.equal(
        url,
        "https://v3.football.api-sports.io/fixtures/lineups?fixture=1",
      );
      assert.equal(options.redirect, "error");
      return Response.json({ response: [], errors: { requests: "quota" } });
    },
  );
  await assert.rejects(
    () => read("fixtures/lineups", { fixture: "1" }),
    /rejected/,
  );
});

function freeTeam(id, opponent, mode) {
  return {
    id,
    opponent,
    status: "matched",
    mode,
    autoMatch: true,
    players: starters.slice(0, 11).map((player) => player.id),
    captain: starters[0].id,
    recipient: "friend-private-id",
    name: "User entered text",
  };
}

test("archives never expose invite tokens, XIs or recipient IDs for private entries", () => {
  const rows = [
    freeTeam("invite-token", "public-token", "link"),
    freeTeam("public-token", "invite-token", "pool"),
  ];
  const start = kickoffDocument(fixture, rows, null);
  assert.deepEqual(start, kickoffDocument(fixture, [...rows].reverse(), null));
  assert.equal(start.entries.filter(({ players }) => players).length, 1);
  const result = resultDocument(fixture, rows, null, {
    uri: "ar://example",
    sha256: "hash",
  });
  assert.equal(result.matches.length, 1);
  assert.equal(result.matches[0].outcome, "draw");
  assert.equal(result.matches[0].leftPoints, 24);
  assert.deepEqual(
    new Set([result.matches[0].left, result.matches[0].right]),
    new Set(start.entries.map(({ id }) => id)),
  );
  assert.doesNotMatch(
    JSON.stringify([start, result]),
    /invite-token|friend-private-id|User entered text/,
  );
});

test("paid results wait for finalized matchups, refunds, and expiry of the draw", () => {
  const paid = { ...fixture, paidAddress: "fixture-pda" };
  const chain = {
    slot: 9,
    blockTime: Date.parse(kickoff) / 1000 + 899,
    entries: [
      {
        address: "entry-1",
        tier: "ten",
        commitment: "hash",
        refunded: false,
        matchup: "match-pda",
      },
      {
        address: "entry-2",
        tier: "ten",
        commitment: "hash",
        refunded: false,
        matchup: "match-pda",
      },
      {
        address: "entry-3",
        tier: "fifty",
        commitment: "hash",
        refunded: false,
      },
    ],
    matches: [
      {
        address: "match-pda",
        left: "entry-1",
        right: "entry-2",
        outcome: null,
      },
    ],
  };
  assert.equal(kickoffDocument(paid, [], chain).entries.length, 3);
  assert.equal(resultDocument(paid, [], chain, {}), null);
  chain.blockTime++;
  assert.equal(resultDocument(paid, [], chain, {}), null);
  chain.matches[0].outcome = "invalid";
  assert.equal(resultDocument(paid, [], chain, {}), null);
  chain.entries[2].refunded = true;
  const result = resultDocument(paid, [], chain, {});
  assert.equal(result.matches[0].outcome, "invalid");
  assert.deepEqual(result.unpaired, [
    { entry: "entry-3", tier: "fifty", status: "refunded" },
  ]);
});

/** Run only against a clean disposable database after applying the migrations.
 * The test rolls the fixture through kickoff without changing the host clock. */
test(
  "worker stages a lineup once and resumes an archive by its saved receipt",
  {
    skip: process.env.GAMEDAY_WORKER_TEST_DB !== "1",
  },
  async () => {
    const timestamp = Math.floor(Date.now() / 1000) + 1800;
    let lineups = [teams[0]];
    let fixtureStatus = "NS";
    const feed = async (path) =>
      path === "fixtures/lineups"
        ? lineups
        : [feedRow(timestamp, fixtureStatus)];
    const report = (_context, error) => {
      throw error;
    };
    const options = {
      funded: true,
      report,
      register: async (id) => {
        assert.equal(
          query(
            "SELECT entries_pending FROM gameday_fixtures WHERE id=:'id';",
            { id },
          ),
          "t",
        );
      },
    };
    await discoverFixtures(feed, new Set([39]));
    await openLineups(feed, options);
    assert.equal(query("SELECT count(*) FROM gameday_fixtures;"), "0");
    lineups = teams;
    fixtureStatus = "PST";
    await openLineups(feed, options);
    assert.equal(query("SELECT count(*) FROM gameday_fixtures;"), "0");
    fixtureStatus = "NS";
    await openLineups(feed, options);
    await openLineups(feed, options);
    assert.equal(query("SELECT count(*) FROM gameday_fixtures;"), "1");
    assert.equal(
      query("SELECT jsonb_array_length(starters) FROM gameday_fixtures;"),
      "22",
    );

    query(`UPDATE gameday_fixtures SET kickoff=now()-interval '3 hours', entries_pending=false, paired=true,
    score_revision=1, match_score='{"state":"void","home":0,"away":0,"points":{}}';`);
    const unexpectedChain = () =>
      assert.fail("Free archives should use PostgreSQL.");
    await queueArchives(unexpectedChain, report);
    const receipt = "a".repeat(42) + "A";
    let bytes;
    await assert.rejects(
      publishArchive(async (payload, options) => {
        bytes = payload;
        assert.equal(options.receiptId, null);
        options.onReceipt(receipt);
        throw new Error("gateway not ready");
      }),
      /gateway not ready/,
    );
    await queueArchives(unexpectedChain, report);
    assert.equal(query("SELECT kind FROM gameday_archives;"), "kickoff");
    assert.equal(
      await publishArchive(async () => assert.fail("backoff")),
      false,
    );
    query("UPDATE gameday_archives SET lease_until=now()-interval '1 second';");
    await publishArchive(async (payload, options) => {
      assert.deepEqual(payload, bytes);
      assert.equal(options.receiptId, receipt);
      return {
        id: receipt,
        sha256: createHash("sha256").update(payload).digest("hex"),
      };
    });
    await queueArchives(unexpectedChain, report);
    await queueArchives(unexpectedChain, report);
    assert.equal(query("SELECT count(*) FROM gameday_archives;"), "2");
    assert.equal(query("SELECT score_archived FROM gameday_fixtures;"), "t");
    assert.equal(
      query(
        "SELECT body::jsonb->'kickoff'->>'uri' FROM gameday_archives WHERE kind='result';",
      ),
      `ar://${receipt}`,
    );
  },
);
