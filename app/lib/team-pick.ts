/** GameDay team picks (coming soon, preview only). Once both clubs confirm
 * their starting lineups, about an hour before kickoff, a player picks 11 of
 * the 22 starters in a legal formation, names a captain, and posts the team.
 * Anyone can answer it with their own team, or a friend can be challenged
 * directly. Players score from what happens in the match; the captain scores
 * double. Pure, so the rules and the demo are tested directly. */

export type Position = "GK" | "DEF" | "MID" | "FWD";
export type Club = "home" | "away";

export interface Player {
  id: string;
  name: string;
  number: number;
  position: Position;
  club: Club;
}

/** The confirmed starters of the demo match. Both clubs and every player are
 * invented. */
const lineup = (club: Club, rows: [string, number, Position][]): Player[] =>
  rows.map(([name, number, position]) => ({
    id: `${club}-${number}`,
    name,
    number,
    position,
    club,
  }));
export const DEMO_LINEUPS: readonly Player[] = [
  ...lineup("home", [
    ["Aldo Brask", 1, "GK"],
    ["Teo Marin", 2, "DEF"],
    ["Iker Solé", 4, "DEF"],
    ["Ravi Kent", 5, "DEF"],
    ["Luca Varn", 3, "DEF"],
    ["Mats Odin", 6, "MID"],
    ["Joel Ferro", 8, "MID"],
    ["Sami Ruel", 10, "MID"],
    ["Noah Dray", 7, "FWD"],
    ["Kai Moreno", 9, "FWD"],
    ["Eli Strand", 11, "FWD"],
  ]),
  ...lineup("away", [
    ["Ivo Kast", 1, "GK"],
    ["Dario Holt", 2, "DEF"],
    ["Femi Adler", 5, "DEF"],
    ["Rune Pike", 4, "DEF"],
    ["Ollie Brand", 3, "DEF"],
    ["Tariq Venn", 6, "MID"],
    ["Hugo Lind", 8, "MID"],
    ["Marco Zeal", 10, "MID"],
    ["Yann Corso", 7, "FWD"],
    ["Bo Tamsin", 9, "FWD"],
    ["Ash Morrow", 11, "FWD"],
  ]),
];

export const TEAM_SIZE = 11;
/** How many of each position a team may have. */
export const POSITION_LIMITS: Record<Position, { min: number; max: number }> = {
  GK: { min: 1, max: 1 },
  DEF: { min: 4, max: 5 },
  MID: { min: 3, max: 4 },
  FWD: { min: 2, max: 3 },
};
export const POSITIONS: readonly Position[] = ["GK", "DEF", "MID", "FWD"];
/** Lineups are confirmed about this long before kickoff; teams open then and
 * lock at kickoff. */
export const LINEUP_LEAD_MINUTES = 60;

export type Counts = Record<Position, number>;

export function countPositions(players: readonly Player[]): Counts {
  const counts: Counts = { GK: 0, DEF: 0, MID: 0, FWD: 0 };
  for (const p of players) counts[p.position] += 1;
  return counts;
}

/** "4-4-2" from the outfield counts. */
export const formationLabel = (c: Counts) => `${c.DEF}-${c.MID}-${c.FWD}`;

export type TeamIssue =
  | { kind: "size"; count: number }
  | { kind: "position"; position: Position; count: number }
  | { kind: "captain" }
  | { kind: "unknown" };

/** Every reason a pick is not a legal team yet; empty when it is. */
export function teamIssues(
  ids: readonly string[],
  captain: string | null,
  pool: readonly Player[] = DEMO_LINEUPS,
): TeamIssue[] {
  const players = ids.map((id) => pool.find((p) => p.id === id));
  if (players.some((p) => !p) || new Set(ids).size !== ids.length)
    return [{ kind: "unknown" }];
  const picked = players as Player[];
  const issues: TeamIssue[] = [];
  if (picked.length !== TEAM_SIZE)
    issues.push({ kind: "size", count: picked.length });
  const counts = countPositions(picked);
  for (const position of POSITIONS) {
    const { min, max } = POSITION_LIMITS[position];
    if (counts[position] < min || counts[position] > max)
      issues.push({ kind: "position", position, count: counts[position] });
  }
  if (!captain || !ids.includes(captain)) issues.push({ kind: "captain" });
  return issues;
}

/** Whether `player` can still be added without breaking a maximum. */
export function canAdd(
  ids: readonly string[],
  player: Player,
  pool: readonly Player[] = DEMO_LINEUPS,
): boolean {
  if (ids.includes(player.id) || ids.length >= TEAM_SIZE) return false;
  const counts = countPositions(
    ids.map((id) => pool.find((p) => p.id === id)!).filter(Boolean),
  );
  if (counts[player.position] >= POSITION_LIMITS[player.position].max)
    return false;
  // Leave room for every position's minimum.
  const after = { ...counts, [player.position]: counts[player.position] + 1 };
  const stillNeeded = POSITIONS.reduce(
    (n, pos) => n + Math.max(0, POSITION_LIMITS[pos].min - after[pos]),
    0,
  );
  return ids.length + 1 + stillNeeded <= TEAM_SIZE;
}

/** Points per event, by the scorer's position. Illustrative: the launch
 * table may change. */
export const POINTS = {
  played: 1,
  goal: { GK: 10, DEF: 6, MID: 5, FWD: 4 } as Record<Position, number>,
  assist: 3,
  cleanSheet: { GK: 4, DEF: 4, MID: 1, FWD: 0 } as Record<Position, number>,
  save: 1,
  yellow: -1,
  red: -3,
} as const;
export const CAPTAIN_MULTIPLIER = 2;

export type MatchEvent =
  | { minute: number; kind: "goal"; player: string; assist?: string }
  | { minute: number; kind: "save"; player: string }
  | { minute: number; kind: "yellow" | "red"; player: string };

/** The scripted demo match: Nova FC 2–1 Vertex United. */
export const DEMO_EVENTS: readonly MatchEvent[] = [
  { minute: 9, kind: "save", player: "away-1" },
  { minute: 17, kind: "goal", player: "home-9", assist: "home-10" },
  { minute: 31, kind: "yellow", player: "away-4" },
  { minute: 38, kind: "save", player: "home-1" },
  { minute: 52, kind: "goal", player: "away-10", assist: "away-7" },
  { minute: 64, kind: "save", player: "away-1" },
  { minute: 77, kind: "goal", player: "home-4", assist: "home-7" },
  { minute: 85, kind: "save", player: "home-1" },
];

/** One player's points after the events up to `minute` (90 = full time, when
 * clean sheets count). */
export function playerPoints(
  player: Player,
  events: readonly MatchEvent[],
  minute: number,
): number {
  let points = minute >= 0 ? POINTS.played : 0;
  let conceded = 0;
  for (const e of events) {
    if (e.minute > minute) continue;
    if (e.kind === "goal") {
      if (e.player === player.id) points += POINTS.goal[player.position];
      if (e.assist === player.id) points += POINTS.assist;
      if (!e.player.startsWith(player.club)) conceded += 1;
    } else if (e.player === player.id)
      points +=
        e.kind === "save"
          ? POINTS.save
          : e.kind === "yellow"
            ? POINTS.yellow
            : POINTS.red;
  }
  if (minute >= 90 && conceded === 0)
    points += POINTS.cleanSheet[player.position];
  return points;
}

/** A team's total; the captain's points count double. */
export function teamPoints(
  ids: readonly string[],
  captain: string | null,
  events: readonly MatchEvent[],
  minute: number,
  pool: readonly Player[] = DEMO_LINEUPS,
): number {
  return ids.reduce((sum, id) => {
    const player = pool.find((p) => p.id === id);
    if (!player) return sum;
    const points = playerPoints(player, events, minute);
    return sum + (id === captain ? points * CAPTAIN_MULTIPLIER : points);
  }, 0);
}

export interface PostedTeam {
  id: string;
  owner: string;
  name: string;
  players: string[];
  captain: string;
  /** Stake in tUSDC, for the preview only. */
  stake: number;
}
const team = (
  id: string,
  owner: string,
  name: string,
  numbers: [Club, number][],
  captain: [Club, number],
  stake: number,
): PostedTeam => ({
  id,
  owner,
  name,
  players: numbers.map(([c, n]) => `${c}-${n}`),
  captain: `${captain[0]}-${captain[1]}`,
  stake,
});
/** Teams other (invented) players have posted, for the open board. */
export const DEMO_POSTED: readonly PostedTeam[] = [
  team(
    "t1",
    "nova.ultra",
    "Nova all in",
    [
      ["home", 1],
      ["home", 2],
      ["home", 4],
      ["home", 5],
      ["home", 3],
      ["home", 6],
      ["home", 8],
      ["home", 10],
      ["home", 7],
      ["home", 9],
      ["away", 10],
    ],
    ["home", 9],
    25,
  ),
  team(
    "t2",
    "midfield.maestro",
    "Five at the back",
    [
      ["away", 1],
      ["home", 2],
      ["home", 4],
      ["away", 5],
      ["away", 4],
      ["away", 3],
      ["home", 10],
      ["away", 8],
      ["away", 10],
      ["away", 9],
      ["home", 11],
    ],
    ["away", 10],
    10,
  ),
  team(
    "t3",
    "keeper.k",
    "Wall and counter",
    [
      ["home", 1],
      ["away", 2],
      ["away", 5],
      ["home", 5],
      ["home", 3],
      ["away", 6],
      ["home", 8],
      ["away", 8],
      ["home", 6],
      ["away", 7],
      ["away", 9],
    ],
    ["away", 7],
    50,
  ),
];
