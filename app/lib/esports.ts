/** Esports preview: demo data for the arena, the game list, the series
 * timeline and the bracket. Teams and players are invented. */

export type Team = "wolves" | "ravens";
export const DEMO_TEAMS: Record<Team, { name: string; tag: string }> = {
  wolves: { name: "Ion Wolves", tag: "ION" },
  ravens: { name: "Hex Ravens", tag: "HEX" },
};
export const PLAYERS: Record<Team, readonly string[]> = {
  wolves: ["Kade", "Rio", "Mako", "Sora", "Vex"],
  ravens: ["Juno", "Pike", "Nyx", "Lark", "Tarn"],
};
export const other = (team: Team): Team =>
  team === "wolves" ? "ravens" : "wolves";

/** One demo round: questions open, lock, the round plays, a result. */
export type ArenaPhase = "buy" | "lock" | "fight" | "win";
export const ARENA_PHASES: readonly [ArenaPhase, number][] = [
  ["buy", 2600],
  ["lock", 1100],
  ["fight", 4000],
  ["win", 2400],
];

export interface Kill {
  /** Team and index of the player who wins the duel, then the loser's index. */
  by: Team;
  killer: number;
  victim: number;
}
export interface ArenaRound {
  round: number;
  site: "A" | "B";
  winner: Team;
  question: {
    text: string;
    kind: "teams" | "yesno";
    answer: Team | "yes" | "no";
  };
  kills: readonly Kill[];
}
const k = (by: Team, killer: number, victim: number): Kill => ({
  by,
  killer,
  victim,
});

export const START_SCORE: readonly [number, number] = [6, 6];
export const ARENA_ROUNDS: readonly ArenaRound[] = [
  {
    round: 13,
    site: "A",
    winner: "wolves",
    question: {
      text: "Who wins round {value0}?",
      kind: "teams",
      answer: "wolves",
    },
    kills: [
      k("wolves", 0, 1),
      k("ravens", 2, 3),
      k("wolves", 1, 0),
      k("wolves", 2, 4),
      k("wolves", 4, 2),
      k("wolves", 1, 3),
    ],
  },
  {
    round: 14,
    site: "B",
    winner: "ravens",
    question: {
      text: "Who gets the first elimination?",
      kind: "teams",
      answer: "ravens",
    },
    kills: [
      k("ravens", 1, 0),
      k("ravens", 3, 2),
      k("wolves", 4, 4),
      k("ravens", 0, 1),
      k("ravens", 2, 3),
      k("ravens", 0, 4),
    ],
  },
  {
    round: 15,
    site: "A",
    winner: "ravens",
    question: {
      text: "Round {value0} lasts over 40 seconds?",
      kind: "yesno",
      answer: "yes",
    },
    kills: [
      k("wolves", 3, 0),
      k("ravens", 1, 3),
      k("ravens", 2, 1),
      k("wolves", 0, 2),
      k("ravens", 4, 0),
      k("ravens", 3, 2),
      k("ravens", 4, 4),
    ],
  },
  {
    round: 16,
    site: "B",
    winner: "wolves",
    question: {
      text: "Who wins round {value0}?",
      kind: "teams",
      answer: "wolves",
    },
    kills: [
      k("wolves", 2, 2),
      k("wolves", 4, 0),
      k("ravens", 3, 1),
      k("wolves", 0, 4),
      k("wolves", 3, 1),
      k("wolves", 0, 3),
    ],
  },
];

/** Score before a round, as [wolves, ravens]. */
export function arenaScoreBefore(index: number): [number, number] {
  const score: [number, number] = [START_SCORE[0], START_SCORE[1]];
  for (const r of ARENA_ROUNDS.slice(0, index))
    score[r.winner === "wolves" ? 0 : 1]++;
  return score;
}

export function nextArenaStep(round: number, phase: ArenaPhase) {
  const i = ARENA_PHASES.findIndex(([name]) => name === phase);
  if (i < ARENA_PHASES.length - 1)
    return { round, phase: ARENA_PHASES[i + 1][0] };
  return {
    round: (round + 1) % ARENA_ROUNDS.length,
    phase: ARENA_PHASES[0][0],
  };
}

/** Players that survive a round. */
export function survivors(round: Pick<ArenaRound, "kills">, team: Team) {
  const out = new Set(
    round.kills.filter((x) => x.by !== team).map((x) => x.victim),
  );
  return PLAYERS[team].map((_, i) => i).filter((i) => !out.has(i));
}

/** Where each player starts and ends a round on the arena's minimap, in the
 * arena SVG's coordinates. Wolves attack from the bottom left, Ravens defend
 * from the top right. */
export const MAP_BOX = { x: 166, y: 40, w: 388, h: 196 } as const;
const SITES = { A: [96, 56], B: [300, 140] } as const;
const SPAWN: Record<Team, readonly [number, number]> = {
  wolves: [26, 172],
  ravens: [362, 46],
};
const HOLD: Record<Team, readonly (readonly [number, number])[]> = {
  wolves: [
    [-46, 30],
    [-30, 40],
    [-14, 44],
    [-52, 10],
    [-34, 20],
  ],
  ravens: [
    [40, -30],
    [26, -38],
    [12, -42],
    [48, -10],
    [30, -18],
  ],
};
export function playerPath(team: Team, i: number, site: "A" | "B") {
  const [sx, sy] = SPAWN[team];
  const from = [sx + (team === "wolves" ? i * 11 : -i * 11), sy + (i % 2) * 8];
  const [hx, hy] = HOLD[team][i];
  const to = [SITES[site][0] + hx * 0.7, SITES[site][1] + hy * 0.7];
  const mid = [(from[0] + to[0]) / 2 + (i - 2) * 9, (from[1] + to[1]) / 2 - 14];
  const p = ([x, y]: number[]) =>
    `${(MAP_BOX.x + x).toFixed(1)} ${(MAP_BOX.y + y).toFixed(1)}`;
  return {
    d: `M${p(from)}Q${p(mid)} ${p(to)}`,
    end: [MAP_BOX.x + to[0], MAP_BOX.y + to[1]] as const,
  };
}
export const sitePoint = (site: "A" | "B") =>
  [MAP_BOX.x + SITES[site][0], MAP_BOX.y + SITES[site][1]] as const;

/** Games the preview lists. Names belong to their owners. */
export type Genre =
  "shooter" | "moba" | "royale" | "fighting" | "sports" | "strategy";
export const GENRE_LABELS: Record<Genre, string> = {
  shooter: "Shooter",
  moba: "MOBA",
  royale: "Battle royale",
  fighting: "Fighting",
  sports: "Sports",
  strategy: "Strategy",
};
export interface EsportsGame {
  key: string;
  title: string;
  genre: Genre;
  art:
    "aim" | "smoke" | "lanes" | "core" | "carball" | "ring" | "duel" | "board";
  markets: readonly string[];
}
export const ESPORTS_GAMES: readonly EsportsGame[] = [
  {
    key: "cs2",
    title: "Counter-Strike 2",
    genre: "shooter",
    art: "aim",
    markets: ["Map winner", "Total rounds", "Pistol round winner"],
  },
  {
    key: "valorant",
    title: "Valorant",
    genre: "shooter",
    art: "smoke",
    markets: ["Map winner", "Series score", "Overtime"],
  },
  {
    key: "dota2",
    title: "Dota 2",
    genre: "moba",
    art: "lanes",
    markets: ["Game winner", "First tower", "Game over 40 minutes"],
  },
  {
    key: "lol",
    title: "League of Legends",
    genre: "moba",
    art: "core",
    markets: ["Game winner", "First tower", "Series score"],
  },
  {
    key: "apex",
    title: "Apex Legends",
    genre: "royale",
    art: "ring",
    markets: ["Match winner", "Most eliminations", "Top 3 finish"],
  },
  {
    key: "sf6",
    title: "Street Fighter 6",
    genre: "fighting",
    art: "duel",
    markets: ["Set winner", "Goes to the last game", "Perfect round"],
  },
  {
    key: "rl",
    title: "Rocket League",
    genre: "sports",
    art: "carball",
    markets: ["Series winner", "Overtime", "Goals over 5.5"],
  },
  {
    key: "chess",
    title: "Chess",
    genre: "strategy",
    art: "board",
    markets: ["Match winner", "Decided in tiebreaks", "Game over 40 moves"],
  },
];

/** A best-of-three series: where it is, and when each market locks and
 * settles. Stage 0 is before the series, 1 to 3 are maps live, 4 is over. */
export const SERIES_STAGES = [
  "Before the series",
  "Map 1 live",
  "Map 2 live",
  "Map 3 live",
  "Series over",
] as const;
export const SERIES_MAPS = ["Foundry", "Harbor", "Spire"] as const;
/** Series score after each stage, as [wolves, ravens]. */
export const SERIES_SCORE: readonly (readonly [number, number])[] = [
  [0, 0],
  [0, 0],
  [1, 0],
  [1, 1],
  [2, 1],
];
export interface SeriesMarket {
  title: string;
  /** Stage the market locks at, and the stage it is settled by. */
  lock: number;
  settle: number;
  result: string;
}
export const SERIES_MARKETS: readonly SeriesMarket[] = [
  { title: "Series winner", lock: 1, settle: 4, result: "Ion Wolves" },
  { title: "Map 1 winner", lock: 1, settle: 2, result: "Ion Wolves" },
  { title: "Map 2 winner", lock: 2, settle: 3, result: "Hex Ravens" },
  { title: "Map 3 winner", lock: 3, settle: 4, result: "Ion Wolves" },
  // Settles the moment map 3 starts: three maps are now certain.
  { title: "Series goes to three maps", lock: 1, settle: 3, result: "YES" },
];
export type SeriesState = "open" | "locked" | "settled";
export const seriesState = (
  m: Pick<SeriesMarket, "lock" | "settle">,
  stage: number,
): SeriesState =>
  stage < m.lock ? "open" : stage < m.settle ? "locked" : "settled";

/** An eight-team bracket with invented teams. Each match lists two slots and
 * the winning slot; later rounds take earlier winners. */
export const BRACKET_TEAMS = [
  "Ion Wolves",
  "Static Foxes",
  "Neon Tide",
  "Iron Owls",
  "Hex Ravens",
  "Pulse Bears",
  "Orbit Kings",
  "Nova Five",
] as const;
/** Winners by round: quarterfinals, semifinals, final (indices into teams). */
export const BRACKET_WINNERS: readonly (readonly number[])[] = [
  [0, 2, 4, 7],
  [0, 4],
  [4],
];
/** Steps of the bracket animation: one per decided match, then a pause. */
export const BRACKET_STEPS =
  BRACKET_WINNERS.reduce((n, round) => n + round.length, 0) + 3;

/** Aim trainer: a 20-second round with up to four targets at once. Targets
 * live shorter and spawn faster as the round goes on; streaks score more,
 * up to a cap. */
export const AIM_ROUND_MS = 20_000;
export const AIM_MAX_TARGETS = 4;
const progress = (elapsed: number) =>
  Math.min(1, Math.max(0, elapsed / AIM_ROUND_MS));
export const targetLife = (elapsed: number) =>
  Math.round(1500 - 650 * progress(elapsed));
export const spawnGap = (elapsed: number) =>
  Math.round(620 - 300 * progress(elapsed));
export const hitPoints = (combo: number) => 100 + Math.min(combo, 10) * 20;

// ----- Tracking: keep the crosshair on a target that drifts and speeds up.
export const TRACK_ROUND_MS = 15_000;
/** Target radius, as a share of the screen's shorter side. */
export const TRACK_RADIUS = 0.07;
/** Where the target is, in percent of the screen, `ms` into the round. Two
 * sine waves at unrelated rates; the speed rises through the round. */
export function trackPoint(ms: number): { x: number; y: number } {
  const t = ms / 1000;
  // Phase grows faster over time: speed goes from 1x to about 1.8x.
  const phase = t + (0.8 * t * t) / (2 * (TRACK_ROUND_MS / 1000));
  return {
    x: 50 + 38 * Math.sin(phase * 1.13),
    y: 52 + 30 * Math.sin(phase * 1.71 + 0.9),
  };
}
/** Whether a pointer at (px, py) percent is on the target, on a screen of
 * `width` x `height` pixels. */
export function onTrack(
  px: number,
  py: number,
  target: { x: number; y: number },
  width: number,
  height: number,
): boolean {
  const dx = ((px - target.x) / 100) * width;
  const dy = ((py - target.y) / 100) * height;
  return Math.hypot(dx, dy) <= TRACK_RADIUS * Math.min(width, height);
}

// ----- Reaction: wait for green, then click.
export const REACTION_ROUNDS = 5;
/** A random wait before green, 1.2 to 3.5 seconds. */
export const reactionDelay = (random: number = Math.random()) =>
  1200 + Math.round(random * 2300);
export type ReactionRating = "elite" | "fast" | "good" | "slow";
/** A rating for an average reaction time in milliseconds. */
export const reactionRating = (ms: number): ReactionRating =>
  ms < 200 ? "elite" : ms < 250 ? "fast" : ms < 320 ? "good" : "slow";
