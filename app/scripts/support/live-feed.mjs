/** GameDay live match logic for the bot, kept free of keys and network so
 * it can be tested: the regulation score, the order of goals, what each
 * market's outcome is, and the markets of one match. */

/** Statuses after regulation time: extra time, its break, penalties, finished. */
export const AFTER_REGULATION = new Set(["FT", "AET", "PEN", "ET", "BT", "P"]);
export const ABANDONED = new Set(["ABD", "CANC", "AWD", "WO"]);
export const STOPPED = new Set(["SUSP", "INT"]);

/** The regulation-time score: extra-time goals do not count. */
export function regulationScore(fx) {
  const status = fx.fixture.status.short;
  const s =
    ["ET", "BT", "P", "AET", "PEN"].includes(status) &&
    fx.score?.fulltime?.home != null
      ? fx.score.fulltime
      : fx.goals;
  return { home: s.home ?? 0, away: s.away ?? 0 };
}

/** Keeps the order of goals as the bot saw them. A goal taken back (VAR)
 * removes that team's latest goal; two new goals between polls are ordered
 * by the API's goal events. */
export function reconcileGoals(known, score, events = []) {
  const goals = known.map((g) => ({ ...g }));
  for (const side of ["home", "away"]) {
    while (goals.filter((g) => g.side === side).length > score[side]) {
      const i = goals.map((g) => g.side).lastIndexOf(side);
      goals.splice(i, 1);
    }
  }
  const added = [];
  for (const side of ["home", "away"])
    for (
      let n = goals.filter((g) => g.side === side).length;
      n < score[side];
      n++
    )
      added.push({ side, n });
  if (added.length > 1) {
    // Order by the minute of each team's matching goal event, if reported.
    const minute = ({ side, n }) => {
      const teamGoals = events.filter(
        (e) =>
          e.type === "Goal" && e.detail !== "Missed Penalty" && e.side === side,
      );
      const e = teamGoals[n];
      return e ? e.time.elapsed * 100 + (e.time.extra ?? 0) : Infinity;
    };
    added.sort((a, b) => minute(a) - minute(b));
  }
  for (const a of added) goals.push({ side: a.side });
  return goals;
}

/** The outcome a market should have now, or null while undecided. */
export function desiredOutcome(spec, goals, over, abandoned) {
  if (spec.kind === "goal") {
    if (goals.length >= spec.n)
      return goals[spec.n - 1].side === spec.side ? "yes" : "no";
  } else if (spec.kind === "goals") {
    if (goals.length >= spec.n) return "yes";
  }
  if (abandoned) return "invalid";
  return over ? "no" : null;
}

const ORDINAL = ["1st", "2nd", "3rd"];
/** The markets of one match, with a rough fair YES price for the seed bids. */
export function slate(home, away) {
  const out = [];
  const prior = { 1: 0.45, 2: 0.33, 3: 0.22 };
  for (const n of [1, 2, 3])
    for (const side of ["home", "away"]) {
      const team = side === "home" ? home : away;
      const other = side === "home" ? away : home;
      out.push({
        slug: `goal-${n}-${side}`,
        kind: "goal",
        n,
        side,
        name: `${team} score the ${ORDINAL[n - 1]} goal`,
        question: `Will ${team} score the ${ORDINAL[n - 1]} goal of ${home} v ${away}?`,
        yes: `Resolve YES if the ${ORDINAL[n - 1]} goal of the match in regulation time (including stoppage time) counts for ${team}. Own goals count for the team credited with them.`,
        no: `Resolve NO if the ${ORDINAL[n - 1]} goal counts for ${other}, or if regulation time ends with fewer than ${n} goals.`,
        p: prior[n],
      });
    }
  for (const n of [2, 3])
    out.push({
      slug: `goals-${n}`,
      kind: "goals",
      n,
      name: `${n} or more goals in ${home} v ${away}`.slice(0, 64),
      question: `Will ${home} v ${away} have ${n} or more goals in regulation time?`,
      yes: `Resolve YES once the match has ${n} goals in regulation time (including stoppage time).`,
      no: `Resolve NO if regulation time ends with fewer than ${n} goals.`,
      p: n === 2 ? 0.62 : 0.38,
    });
  return out;
}

/** The parts of an API-Football fixture response that decide a market: kept
 * as evidence (lineups, statistics and players are left out to stay small). */
export function evidenceView(body) {
  return {
    ...body,
    response: (body.response ?? []).map((f) => ({
      fixture: f.fixture,
      league: f.league,
      teams: f.teams,
      goals: f.goals,
      score: f.score,
      events: f.events,
    })),
  };
}
