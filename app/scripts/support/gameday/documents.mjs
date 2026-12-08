import { createHash } from "node:crypto";
import { lineupScore } from "../../../lib/gameday-scoring.ts";
import { CAPTAIN_MULTIPLIER, POINTS } from "../../../lib/team-pick.ts";

function privateHash(domain, value) {
  return createHash("sha256")
    .update(JSON.stringify([domain, value]))
    .digest("hex");
}

function freeReference(team) {
  // The row ID is itself an invitation token. Keep it out of public storage
  // and use it as a high-entropy salt for the anonymous archive reference.
  return privateHash("outcomia:gameday:entry:v1", team.id);
}

function byKey(rows, key) {
  return [...rows].sort((a, b) =>
    a[key] < b[key] ? -1 : a[key] > b[key] ? 1 : 0,
  );
}

function fixtureDocument(fixture) {
  return {
    id: fixture.id,
    title: fixture.title,
    kickoff: new Date(fixture.kickoff).toISOString(),
    paidFixture: fixture.paidAddress,
    rules: fixture.paidRulesUri,
    scoring: { points: POINTS, captainMultiplier: CAPTAIN_MULTIPLIER },
  };
}

/** One pre-draw roster per fixture. Paid commitments are from Solana, even
 * for entries the web board never received. Reveal only public-pool picks. */
export function kickoffDocument(fixture, teams, chain) {
  if (fixture.paidAddress && !chain) return null;
  const publicPaid = new Set(
    teams
      .filter(({ mode }) => mode === "pool")
      .map(({ paidEntry }) => paidEntry),
  );
  const entries = chain
    ? byKey(chain.entries, "address").map((entry) => ({
        id: entry.address,
        tier: entry.tier,
        commitment: entry.commitment,
        autoMatch: entry.autoMatch,
        ...(publicPaid.has(entry.address) ? paidSelection(fixture, entry) : {}),
      }))
    : teams.map((team) => ({
        id: freeReference(team),
        commitment: privateHash("outcomia:gameday:private-lineup:v1", [
          team.id,
          [...team.players].sort(),
          team.captain,
        ]),
        autoMatch: team.autoMatch,
        ...(team.mode === "pool"
          ? { players: [...team.players].sort(), captain: team.captain }
          : {}),
      }));
  return {
    schema: "outcomia.gameday.kickoff.v1",
    fixture: fixtureDocument(fixture),
    source: "API-Football",
    starters: fixture.starters,
    ...(chain ? { finalizedSlot: chain.slot } : {}),
    entries: byKey(entries, "id"),
  };
}

/** A paid XI is encoded against the exact roster order pinned on Solana. */
function paidSelection({ starters }, entry) {
  return {
    players: starters.flatMap(({ id }, index) =>
      entry.mask & (1 << index) ? [id] : [],
    ),
    captain: starters[entry.captainSlot].id,
  };
}

function freeResults(fixture, teams) {
  const byId = new Map(teams.map((team) => [team.id, team]));
  const matches = [];
  const unpaired = [];
  for (const team of teams) {
    const left = freeReference(team);
    const opponent = byId.get(team.opponent);
    if (!opponent) {
      unpaired.push({ entry: left, status: team.status });
      continue;
    }
    const right = freeReference(opponent);
    if (left > right) continue;
    const [leftPoints, rightPoints] =
      fixture.score.state === "void"
        ? [null, null]
        : [
            lineupScore(team, fixture.score),
            lineupScore(opponent, fixture.score),
          ];
    const outcome =
      fixture.score.state === "void"
        ? "void"
        : leftPoints === rightPoints
          ? "draw"
          : leftPoints > rightPoints
            ? "left"
            : "right";
    matches.push({ left, right, leftPoints, rightPoints, outcome });
  }
  return {
    matches: byKey(matches, "left"),
    unpaired: byKey(unpaired, "entry"),
  };
}

/** Use actual finalized payouts for funded fixtures. The score snapshot is
 * included as a separate versioned record. The proposal's evidence hash
 * identifies which bytes the resolver used for each on-chain matchup. */
export function resultDocument(fixture, teams, chain, kickoff) {
  const finalScore = ["final", "void"].includes(fixture.score?.state);
  let results;
  if (fixture.paidAddress) {
    if (
      !chain ||
      chain.blockTime < Date.parse(fixture.kickoff) / 1000 + 900 ||
      chain.matches.some(({ outcome }) => !outcome) ||
      chain.entries.some(({ refunded, matchup }) => !refunded && !matchup)
    )
      return null;
    const timedOut =
      chain.blockTime >= Date.parse(fixture.kickoff) / 1000 + 604800;
    if (!finalScore && !timedOut) return null;
    results = {
      finalizedSlot: chain.slot,
      matches: byKey(chain.matches, "address"),
      unpaired: byKey(
        chain.entries
          .filter(({ refunded }) => refunded)
          .map(({ address, tier }) => ({
            entry: address,
            tier,
            status: "refunded",
          })),
        "entry",
      ),
    };
  } else {
    if (!fixture.paired || !finalScore) return null;
    results = freeResults(fixture, teams);
  }
  return {
    schema: "outcomia.gameday.result.v1",
    fixture: fixtureDocument(fixture),
    kickoff,
    score: finalScore ? { revision: fixture.revision, ...fixture.score } : null,
    ...results,
  };
}
