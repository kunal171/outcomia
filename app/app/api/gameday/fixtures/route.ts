import { gamedayFixtures } from "../../../../lib/gameday-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GameDay's matches: details from ESPN, markets from the chain. */
export async function GET() {
  try {
    const fixtures = await gamedayFixtures();
    return Response.json(
      { fixtures },
      {
        headers: {
          "Cache-Control": "public, s-maxage=30, stale-while-revalidate=60",
        },
      },
    );
  } catch {
    return Response.json(
      { error: "Matches are unavailable right now" },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }
}
