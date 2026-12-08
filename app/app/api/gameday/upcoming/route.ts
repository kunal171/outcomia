/** Schedule discovery runs separately from on-chain market discovery. A
 * scheduled fixture does not imply there's a market or a registered XI. */
import { connection } from "next/server";
import {
  espnMatch,
  type EspnSummary,
  type Fixture,
} from "../../../../lib/gameday-fixtures";

type Scoreboard = {
  events?: EspnSummary["header"][];
};

const SCOREBOARD =
  "https://site.api.espn.com/apis/site/v2/sports/soccer/all/scoreboard";
const DAY_MS = 86_400_000;

async function readDay(date: string, after: number): Promise<Fixture[]> {
  const result = await fetch(`${SCOREBOARD}?dates=${date}`, {
    next: { revalidate: 300 },
    signal: AbortSignal.timeout(5000),
  });
  if (!result.ok) throw new Error("Football schedule unavailable");
  const body = (await result.json()) as Scoreboard;
  return (body.events ?? []).flatMap((event) => {
    try {
      const competition = event.competitions[0];
      if (competition.status.type.state !== "pre") return [];
      const match = espnMatch({
        header: {
          ...event,
          competitions: [
            {
              ...competition,
              competitors: competition.competitors.map((side) => ({
                ...side,
                team: {
                  ...side.team,
                  logos:
                    side.team.logos ??
                    (side.team.logo
                      ? [{ href: side.team.logo, rel: ["default"] }]
                      : []),
                },
              })),
            },
          ],
        },
      });
      return Number.isSafeInteger(match.fixtureId) && match.kickoff > after
        ? [{ ...match, close: match.kickoff, live: false, markets: [] }]
        : [];
    } catch {
      return [];
    }
  });
}

export async function GET() {
  await connection();
  const now = Date.now();
  const dates = Array.from({ length: 3 }, (_, index) =>
    new Date(now + index * DAY_MS)
      .toISOString()
      .slice(0, 10)
      .replaceAll("-", ""),
  );
  const results = await Promise.allSettled(
    dates.map((date) => readDay(date, now / 1000)),
  );
  const successful = results.filter((result) => result.status === "fulfilled");
  if (!successful.length) {
    return Response.json(
      { error: "Upcoming matches are unavailable" },
      { status: 503 },
    );
  }
  const ordered = successful
    .flatMap((result) => result.value)
    .sort((a, b) => a.kickoff - b.kickoff);
  const fixtures = Array.from(
    new Map(ordered.map((match) => [match.fixtureId, match])).values(),
  ).slice(0, 12);
  return Response.json(
    { fixtures },
    {
      headers: {
        "Cache-Control": "public, s-maxage=60, stale-while-revalidate=60",
      },
    },
  );
}
