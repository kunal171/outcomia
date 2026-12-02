/** Real devnet matches on GameDay. Admins create each market by hand with
 * published rules; this list only says which ones to show. The addresses
 * belong to the devnet program and mean nothing on another network. */
export interface Fixture {
  home: string;
  away: string;
  competition: string;
  /** Kickoff, in Unix seconds. */
  kickoff: number;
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
    markets: [
      {
        address: "FPtKr8aXNyKoWbUXndxPt9bmXzF8Jc9oRw1T8tXBpDUT",
        label: "Chelsea to win",
      },
    ],
  },
  {
    home: "Tottenham Hotspur",
    away: "Arsenal",
    competition: "Premier League",
    kickoff: Date.UTC(2026, 11, 6, 16, 30) / 1000,
    markets: [
      {
        address: "5kF4a1oYUFoFcH5BoarfSMwrUPGy6y1TXTPuTFJBRbvM",
        label: "Arsenal to win",
      },
    ],
  },
];

/** The fixture and market for a market address, if GameDay shows it. */
export function fixtureFor(address: string) {
  for (const fixture of FIXTURES) {
    const market = fixture.markets.find((m) => m.address === address);
    if (market) return { fixture, market };
  }
  return null;
}
