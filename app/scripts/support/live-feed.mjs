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

/** ESPN's soccer statuses as API-Football's short codes. */
const ESPN_STATUS = {
  STATUS_SCHEDULED: "NS",
  STATUS_FIRST_HALF: "1H",
  STATUS_HALFTIME: "HT",
  STATUS_SECOND_HALF: "2H",
  STATUS_END_OF_REGULATION: "BT",
  STATUS_OVERTIME: "ET",
  STATUS_FIRST_HALF_EXTRA_TIME: "ET",
  STATUS_SECOND_HALF_EXTRA_TIME: "ET",
  STATUS_HALFTIME_EXTRA_TIME: "BT",
  STATUS_END_OF_EXTRATIME: "BT",
  STATUS_SHOOTOUT: "P",
  STATUS_FULL_TIME: "FT",
  STATUS_FINAL: "FT",
  STATUS_FINAL_AET: "AET",
  STATUS_FINAL_PEN: "PEN",
  STATUS_ABANDONED: "ABD",
  STATUS_CANCELED: "CANC",
  STATUS_POSTPONED: "PST",
  STATUS_SUSPENDED: "SUSP",
};

/** "45'+3'" as API-Football's { elapsed, extra }. */
function espnClock(text) {
  const m = /(\d+)'(?:\+(\d+)')?/.exec(text ?? "");
  return m
    ? { elapsed: Number(m[1]), extra: m[2] ? Number(m[2]) : null }
    : { elapsed: null, extra: null };
}

/** An ESPN match summary (site.api.espn.com …/soccer/all/summary?event=<id>)
 * as an API-Football fixtures response, so the bot runs the same on either
 * feed. Only what the bot reads is kept: status, teams, score and the goal,
 * red card and VAR events. */
export function fromEspn(summary) {
  const c = summary.header.competitions[0];
  const type = c.status.type;
  const short =
    ESPN_STATUS[type.name] ??
    (type.state === "pre" ? "NS" : type.state === "post" ? "FT" : "LIVE");
  const team = (side) => {
    const t = c.competitors.find((x) => x.homeAway === side);
    return {
      id: Number(t.team.id),
      name: t.team.displayName,
      score: Number(t.score ?? 0),
    };
  };
  const home = team("home"),
    away = team("away");
  const events = [];
  for (const k of summary.keyEvents ?? []) {
    const kind = k.type?.type ?? "";
    const base = {
      team: k.team?.id ? { id: Number(k.team.id) } : null,
      time: espnClock(k.clock?.displayValue),
      period: k.period?.number ?? null,
    };
    if (k.scoringPlay && !/shootout/.test(kind))
      events.push({
        ...base,
        type: "Goal",
        detail: /own/.test(kind)
          ? "Own Goal"
          : /penalty/.test(kind)
            ? "Penalty"
            : "Normal Goal",
      });
    else if (/red-card/.test(kind))
      events.push({ ...base, type: "Card", detail: "Red Card" });
    else if (/var/.test(kind))
      events.push({ ...base, type: "Var", detail: k.type?.text ?? "VAR" });
  }
  // The regulation score once extra time starts: goals of the two halves.
  const extra = ["ET", "BT", "P", "AET", "PEN"].includes(short);
  const inRegulation = (side) =>
    Math.min(
      side.score,
      events.filter(
        (e) => e.type === "Goal" && e.team?.id === side.id && e.period <= 2,
      ).length,
    );
  return {
    response: [
      {
        fixture: {
          id: Number(summary.header.id),
          date: c.date,
          status: {
            short,
            long: type.description,
            elapsed: espnClock(c.status.displayClock).elapsed,
          },
        },
        league: { name: summary.header.league?.name ?? "" },
        teams: {
          home: { id: home.id, name: home.name },
          away: { id: away.id, name: away.name },
        },
        goals: { home: home.score, away: away.score },
        score: {
          fulltime: extra
            ? { home: inRegulation(home), away: inRegulation(away) }
            : { home: null, away: null },
        },
        events,
      },
    ],
  };
}
