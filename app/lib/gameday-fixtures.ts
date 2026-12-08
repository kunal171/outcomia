/** GameDay matches. Match details (teams, kickoff, live state and score)
 * come from ESPN's public scoreboard, read by the server
 * (`/api/gameday/fixtures`). Matches with GameDay live markets are found on
 * chain, where each live market carries its match id. Pre-match markets have
 * no such link on chain, so `MATCH_MARKETS` says which match they belong to.
 * The addresses belong to the devnet program. */
export interface MatchMarket {
  /** A binary market: YES means the named club wins. */
  address: string;
  label: string;
}

/** Pre-match markets of a match, by ESPN match id. */
export const MATCH_MARKETS: readonly {
  fixtureId: number;
  markets: readonly MatchMarket[];
}[] = [
  {
    // Chelsea v Liverpool, 5 Dec 2026
    fixtureId: 401879213,
    markets: [
      {
        address: "FPtKr8aXNyKoWbUXndxPt9bmXzF8Jc9oRw1T8tXBpDUT",
        label: "Chelsea to win",
      },
    ],
  },
  {
    // Athletic Club v Real Madrid, 6 Dec 2026
    fixtureId: 401882785,
    markets: [
      {
        address: "6ZPL8LVzPRcaixcEEbxJqGyyRyJ1JRdiBs93GnVYAkHZ",
        label: "Real Madrid to win",
      },
    ],
  },
  {
    // Tottenham Hotspur v Arsenal, 6 Dec 2026
    fixtureId: 401879209,
    markets: [
      {
        address: "5kF4a1oYUFoFcH5BoarfSMwrUPGy6y1TXTPuTFJBRbvM",
        label: "Arsenal to win",
      },
    ],
  },
];

export interface MatchStatus {
  /** ESPN's state: before kickoff, in play, or over. */
  state: "pre" | "in" | "post";
  /** While in play, ESPN's short status, such as 67' or HT. */
  clock: string;
  home: number;
  away: number;
}

/** A club crest from ESPN, for light and for dark backgrounds. */
export interface TeamLogo {
  onLight: string;
  onDark: string;
}

export interface Fixture {
  /** ESPN match id; GameDay live markets are registered under it. */
  fixtureId: number;
  home: string;
  away: string;
  competition: string;
  sourceUrl?: string;
  /** Kickoff, in Unix seconds. */
  kickoff: number;
  /** When its pre-match markets stop trading (the earliest close on chain),
   * in Unix seconds; the kickoff when it has none. */
  close: number;
  status: MatchStatus | null;
  logos: { home: TeamLogo | null; away: TeamLogo | null };
  /** Whether the match has GameDay live markets on chain. */
  live: boolean;
  markets: readonly MatchMarket[];
}

/** ESPN league slugs as GameDay names them. */
const COMPETITIONS: Record<string, string> = {
  "eng.1": "Premier League",
  "esp.1": "LaLiga",
  "esp.w.1": "Liga F (Women)",
  "ita.1": "Serie A",
  "ger.1": "Bundesliga",
  "fra.1": "Ligue 1",
  "uefa.champions": "Champions League",
  "uefa.europa": "Europa League",
};

export interface EspnSummary {
  header: {
    id: string;
    league?: { name?: string; slug?: string };
    competitions: {
      date: string;
      status: {
        displayClock?: string;
        type: { state: string; shortDetail?: string; name?: string };
      };
      competitors: {
        homeAway: string;
        score?: string;
        team: {
          displayName: string;
          logos?: { href?: string; rel?: string[] }[];
        };
      }[];
    }[];
  };
}

/** Crests are only taken from ESPN's image host. */
const LOGO_HOST = "https://a.espncdn.com/";
function teamLogo(
  logos: { href?: string; rel?: string[] }[] | undefined,
): TeamLogo | null {
  const pick = (rel: string) =>
    logos?.find((l) => l.rel?.includes(rel) && l.href?.startsWith(LOGO_HOST))
      ?.href;
  const onLight = pick("default");
  if (!onLight) return null;
  return { onLight, onDark: pick("dark") ?? onLight };
}

/** The match details of an ESPN summary (…/soccer/all/summary?event=<id>). */
export function espnMatch(
  summary: EspnSummary,
): Omit<Fixture, "close" | "live" | "markets"> {
  const h = summary.header;
  const c = h.competitions[0];
  const side = (s: string) => {
    const t = c.competitors.find((x) => x.homeAway === s);
    if (!t) throw new Error(`ESPN match ${h.id} has no ${s} team`);
    return t;
  };
  const home = side("home"),
    away = side("away");
  const state = c.status.type.state;
  return {
    fixtureId: Number(h.id),
    home: home.team.displayName,
    away: away.team.displayName,
    competition:
      COMPETITIONS[h.league?.slug ?? ""] ?? h.league?.name ?? "Football",
    kickoff: Math.floor(Date.parse(c.date) / 1000),
    logos: { home: teamLogo(home.team.logos), away: teamLogo(away.team.logos) },
    status:
      state === "pre" || state === "in" || state === "post"
        ? {
            state,
            clock:
              state === "in"
                ? (c.status.type.shortDetail ?? c.status.displayClock ?? "")
                : "",
            home: Number(home.score ?? 0),
            away: Number(away.score ?? 0),
          }
        : null,
  };
}

/** Ninety minutes, half time and stoppage time. */
export const MATCH_SECONDS = 115 * 60;
/** How long a finished match stays on GameDay's match list. */
export const SHOWN_AFTER_KICKOFF = 3 * 3600;

/** Whether a match has moved from the match list to past matches. */
export const isPastFixture = (f: Pick<Fixture, "kickoff">, now: number) =>
  f.kickoff <= now - SHOWN_AFTER_KICKOFF;

/** Past matches at `now` (Unix seconds), the latest first. */
export function pastFixtures<T extends Pick<Fixture, "kickoff">>(
  fixtures: readonly T[],
  now: number,
): T[] {
  return fixtures
    .filter((f) => isPastFixture(f, now))
    .sort((a, b) => b.kickoff - a.kickoff);
}

export type FixtureStage = "open" | "closed" | "in-play" | "full-time";

/** Where a match stands at `now` (Unix seconds): trading open, trading closed
 * before kickoff, in play, or over and waiting for its result. ESPN's state
 * wins over the clock when known (a late kickoff, a long stoppage). */
export function fixtureStage(
  f: Pick<Fixture, "kickoff" | "close"> & { status?: MatchStatus | null },
  now: number,
): FixtureStage {
  const state = f.status?.state;
  if (state === "post") return "full-time";
  if (state === "in") return "in-play";
  if (state !== "pre") {
    if (now >= f.kickoff + MATCH_SECONDS) return "full-time";
    if (now >= f.kickoff) return "in-play";
  }
  return now >= f.close ? "closed" : "open";
}

/** The fixture and market for a market address, if GameDay shows it. */
export function fixtureFor(fixtures: readonly Fixture[], address: string) {
  for (const fixture of fixtures) {
    const market = fixture.markets.find((m) => m.address === address);
    if (market) return { fixture, market };
  }
  return null;
}
