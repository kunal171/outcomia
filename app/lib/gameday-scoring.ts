import { CAPTAIN_MULTIPLIER, POINTS, type Player } from "./team-pick.ts";

export type MatchScore = {
  state: "live" | "final" | "void";
  home: number;
  away: number;
  points: Record<string, number>;
};

const statFields = ["goals", "assists", "saves", "yellow", "red"] as const;

function isCount(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 0 &&
    value <= 100
  );
}

/** Calculate a replacement score from the complete snapshot for the registered
 * starters. Club totals include substitute goals and own goals. Per-player
 * goals exclude own goals, so they may add up to less than the club score. */
export function scoreMatch(
  snapshot: unknown,
  starters: readonly Player[],
): MatchScore {
  if (!snapshot || typeof snapshot !== "object")
    throw new Error("Expected a match snapshot.");
  const { state, home, away, players } = snapshot as Record<string, unknown>;
  if (state !== "live" && state !== "final" && state !== "void")
    throw new Error("Match state must be live, final or void.");
  if (state === "void") return { state, home: 0, away: 0, points: {} };
  if (
    !isCount(home) ||
    !isCount(away) ||
    !Array.isArray(players) ||
    players.length !== starters.length
  )
    throw new Error(
      "Provide both club scores and one stat row per registered starter.",
    );

  const roster = new Map(starters.map((player) => [player.id, player]));
  const seen = new Set<string>();
  const goalsByClub = { home: 0, away: 0 };
  const rows: [string, number][] = [];
  for (const stats of players) {
    const player =
      stats && typeof stats.id === "string" ? roster.get(stats.id) : undefined;
    if (
      !player ||
      seen.has(player.id) ||
      statFields.some((field) => !isCount(stats[field])) ||
      typeof stats.played !== "boolean" ||
      (!stats.played && statFields.some((field) => stats[field] > 0)) ||
      stats.yellow > 2 ||
      stats.red > 1
    ) {
      throw new Error("Invalid or duplicate player stats.");
    }
    seen.add(player.id);
    goalsByClub[player.club] += stats.goals;
    const conceded = player.club === "home" ? away : home;
    // Matches use the preview rules: a clean sheet is a club result at full
    // time. A listed starter who never played is eligible for no points.
    const cleanSheet =
      state === "final" && conceded === 0
        ? POINTS.cleanSheet[player.position]
        : 0;
    const points = stats.played
      ? POINTS.played +
        stats.goals * POINTS.goal[player.position] +
        stats.assists * POINTS.assist +
        stats.saves * POINTS.save +
        stats.yellow * POINTS.yellow +
        stats.red * POINTS.red +
        cleanSheet
      : 0;
    rows.push([player.id, points]);
  }
  if (goalsByClub.home > home || goalsByClub.away > away)
    throw new Error("Player goals exceed the club score.");
  return { state, home, away, points: Object.fromEntries(rows) };
}

type ScoredTeam = { players: readonly string[]; captain: string };

/** Sum the fixture's published points, counting the captain twice. */
export function lineupScore(team: ScoredTeam, score: MatchScore): number {
  return team.players.reduce(
    (total, id) =>
      total + score.points[id] * (id === team.captain ? CAPTAIN_MULTIPLIER : 1),
    0,
  );
}
