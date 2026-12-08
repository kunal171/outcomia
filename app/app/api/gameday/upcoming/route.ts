/** Schedule discovery runs separately from on-chain market discovery. A
 * scheduled fixture does not imply there's a market or a registered XI. */
import { connection } from "next/server";
import {
  espnMatch,
  type EspnSummary,
  type Fixture,
} from "../../../../lib/gameday-fixtures";

type Scoreboard = {
  events?: {
    id: string;
    date: string;
    status?: { type?: { state?: string } };
  }[];
};

const ESPN = "https://site.api.espn.com/apis/site/v2/sports/soccer/all";
const DAY_MS = 86_400_000;
const LIMIT = 12;

async function readDay(date: string, after: number) {
  const result = await fetch(`${ESPN}/scoreboard?dates=${date}`, {
    next: { revalidate: 300 },
    signal: AbortSignal.timeout(5000),
  });
  if (!result.ok) throw new Error("Football schedule unavailable");
  const body = (await result.json()) as Scoreboard;
  return (body.events ?? []).flatMap((event) => {
    const kickoff = Date.parse(event.date) / 1000;
    const id = Number(event.id);
    return typeof event.id === "string" &&
      /^\d+$/.test(event.id) &&
      Number.isSafeInteger(id) &&
      id > 0 &&
      event.status?.type?.state === "pre" &&
      kickoff > after
      ? [{ id, kickoff }]
      : [];
  });
}

/** The mixed scoreboard lacks competition metadata. Recheck the ID, kickoff,
 * status and league against the specific fixture before presenting it. */
async function readMatch(id: number, after: number): Promise<Fixture | null> {
  try {
    const result = await fetch(`${ESPN}/summary?event=${id}`, {
      next: { revalidate: 300 },
      signal: AbortSignal.timeout(5000),
    });
    if (!result.ok) throw new Error("Match details unavailable");
    const body = (await result.json()) as EspnSummary;
    const competition = body.header?.competitions?.[0];
    if (
      !competition ||
      Number(body.header.id) !== id ||
      !body.header.league?.name
    )
      throw new Error("Match identity or competition unavailable");
    if (
      competition.status.type.state !== "pre" ||
      /POSTPONED|CANCELLED|CANCELED|ABANDONED|SUSPENDED|DELAYED/.test(
        competition.status.type.name ?? "",
      )
    )
      return null;
    const match = espnMatch(body);
    if (!match.home || !match.away || !(match.kickoff > after)) return null;
    return {
      ...match,
      close: match.kickoff,
      live: false,
      markets: [],
      sourceUrl: `https://www.espn.com/soccer/match/_/gameId/${id}`,
    };
  } catch {
    throw new Error("Match details unavailable");
  }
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
  const ids = [...new Set(ordered.map((event) => event.id))].slice(0, LIMIT);
  const matches = await Promise.allSettled(
    ids.map((id) => readMatch(id, now / 1000)),
  );
  if (matches.length && matches.every((match) => match.status === "rejected")) {
    return Response.json(
      { error: "Upcoming match details are unavailable" },
      { status: 503 },
    );
  }
  const fixtures = matches
    .flatMap((match) =>
      match.status === "fulfilled" && match.value ? [match.value] : [],
    )
    .sort((a, b) => a.kickoff - b.kickoff);
  return Response.json(
    { fixtures },
    {
      headers: {
        "Cache-Control": "public, s-maxage=60, stale-while-revalidate=60",
      },
    },
  );
}
