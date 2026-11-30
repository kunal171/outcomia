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
