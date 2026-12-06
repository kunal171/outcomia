/** Real devnet matches on GameDay. Admins create each market by hand with
 * published rules; this list only says which ones to show. The addresses
 * belong to the devnet program and mean nothing on another network. */
export interface Fixture {
  home: string;
  away: string;
  competition: string;
  /** Kickoff, in Unix seconds. */
  kickoff: number;
  /** When its markets stop trading, in Unix seconds: the close set on chain. */
  close: number;
  /** The live feed's match id (API-Football, or ESPN for the keyless devnet
   * feed), when the match has GameDay live markets registered under it. */
  fixtureId?: number;
  markets: {
    /** A binary market: YES means the named club wins. */
    address: string;
    label: string;
  }[];
}

export const FIXTURES: readonly Fixture[] = [
  {
    home: "Chelsea",
    away: "Liverpool",
    competition: "Premier League",
    kickoff: Date.UTC(2026, 11, 5, 12, 30) / 1000,
    close: Date.UTC(2026, 11, 5, 12, 15) / 1000,
    markets: [
      {
        address: "FPtKr8aXNyKoWbUXndxPt9bmXzF8Jc9oRw1T8tXBpDUT",
        label: "Chelsea to win",
      },
    ],
  },
  {
    home: "Athletic Club",
    away: "Real Madrid",
    competition: "LaLiga",
    kickoff: Date.UTC(2026, 11, 6, 15, 15) / 1000,
    close: Date.UTC(2026, 11, 6, 15, 0) / 1000,
    markets: [
      {
        address: "6ZPL8LVzPRcaixcEEbxJqGyyRyJ1JRdiBs93GnVYAkHZ",
        label: "Real Madrid to win",
      },
    ],
  },
  {
    home: "Tottenham Hotspur",
    away: "Arsenal",
    competition: "Premier League",
    kickoff: Date.UTC(2026, 11, 6, 16, 30) / 1000,
    close: Date.UTC(2026, 11, 6, 16, 15) / 1000,
    fixtureId: 401879209,
    markets: [
      {
        address: "5kF4a1oYUFoFcH5BoarfSMwrUPGy6y1TXTPuTFJBRbvM",
        label: "Arsenal to win",
      },
    ],
  },
];

/** Ninety minutes, half time and stoppage time. */
export const MATCH_SECONDS = 115 * 60;
/** How long a finished match stays on GameDay. */
export const SHOWN_AFTER_KICKOFF = 3 * 3600;

export type FixtureStage = "open" | "closed" | "in-play" | "full-time";

/** Where a match stands at `now` (Unix seconds): trading open, trading closed
 * before kickoff, in play, or over and waiting for its result. */
export function fixtureStage(
  f: Pick<Fixture, "kickoff" | "close">,
  now: number,
): FixtureStage {
  if (now >= f.kickoff + MATCH_SECONDS) return "full-time";
  if (now >= f.kickoff) return "in-play";
  if (now >= f.close) return "closed";
  return "open";
}

/** The fixture and market for a market address, if GameDay shows it. */
export function fixtureFor(address: string) {
  for (const fixture of FIXTURES) {
    const market = fixture.markets.find((m) => m.address === address);
    if (market) return { fixture, market };
  }
  return null;
}
