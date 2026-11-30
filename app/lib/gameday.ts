/** GameDay preview: the example windows the match clock explains. Each market
 * locks before the part of the match it predicts (docs/roadmap.md, GameDay). */
export const CLOCK_START = -15;
export const CLOCK_END = 105;

export interface MatchWindow {
  key: "result" | "second" | "quarter";
  title: string;
  rule: string;
  /** Minute trading locks, and minute the predicted part ends. */
  lock: number;
  end: number;
}
export const MATCH_WINDOWS: readonly MatchWindow[] = [
  {
    key: "result",
    title: "Home win, draw or away win",
    rule: "Locks at kickoff",
    lock: 0,
    end: 90,
  },
  {
    key: "second",
    title: "Goals in the second half",
    rule: "Locks at half-time",
    lock: 45,
    end: 90,
  },
  {
    key: "quarter",
    title: "A goal between 60′ and 75′",
    rule: "Locks at 60′",
    lock: 60,
    end: 75,
  },
];

export type WindowState = "open" | "locked" | "ended";
export const windowState = (
  w: Pick<MatchWindow, "lock" | "end">,
  minute: number,
): WindowState =>
  minute < w.lock ? "open" : minute < w.end ? "locked" : "ended";

/** Position on the clock's track, as a percentage. */
export const clockPercent = (minute: number) =>
  ((Math.min(CLOCK_END, Math.max(CLOCK_START, minute)) - CLOCK_START) /
    (CLOCK_END - CLOCK_START)) *
  100;

/** The demo match. Both clubs are invented; nothing here is a real result. */
export const DEMO_CLUBS = {
  home: { name: "Nova FC", short: "NOV" },
  away: { name: "Vertex United", short: "VTX" },
} as const;
export type Side = keyof typeof DEMO_CLUBS;

export interface DemoQuestion {
  /** Translation key; `{value0}` is the named club. */
  text: string;
  club?: Side;
  /** YES and NO, or one chip per club plus no goal. */
  kind: "binary" | "next";
}
export interface DemoScene {
  scorer: Side;
  score: readonly [home: number, away: number];
  minute: number;
  questions: readonly DemoQuestion[];
  /** Where the ball crosses the line, in the stadium's drawing units. */
  target: readonly [x: number, y: number];
}
export const DEMO_SCENES: readonly DemoScene[] = [
  {
    scorer: "home",
    score: [1, 0],
    minute: 23,
    target: [418, 162],
    questions: [
      { text: "Will {value0} equalize?", club: "away", kind: "binary" },
      { text: "Will {value0} make it 2–0?", club: "home", kind: "binary" },
    ],
  },
  {
    scorer: "away",
    score: [1, 1],
    minute: 58,
    target: [302, 158],
    questions: [
      { text: "Who scores next?", kind: "next" },
      { text: "Will there be another goal?", kind: "binary" },
    ],
  },
  {
    scorer: "home",
    score: [2, 1],
    minute: 81,
    target: [324, 144],
    questions: [
      { text: "Will {value0} equalize?", club: "away", kind: "binary" },
      { text: "Will {value0} win?", club: "home", kind: "binary" },
    ],
  },
];
/** The score before a scene's goal: the previous scene's, or 0–0. */
export const scoreBefore = (scene: number): readonly [number, number] =>
  scene === 0 ? [0, 0] : DEMO_SCENES[scene - 1].score;

/** Phases of a scene and how long each lasts, in milliseconds. */
export const DEMO_PHASES = [
  ["lock", 1300],
  ["shot", 1000],
  ["goal", 2100],
  ["ask", 4600],
] as const;
export type DemoPhase = (typeof DEMO_PHASES)[number][0];
export const nextDemoStep = (scene: number, phase: DemoPhase) => {
  const i = DEMO_PHASES.findIndex(([name]) => name === phase);
  return i + 1 < DEMO_PHASES.length
    ? { scene, phase: DEMO_PHASES[i + 1][0] }
    : { scene: (scene + 1) % DEMO_SCENES.length, phase: DEMO_PHASES[0][0] };
};
