import { after } from "next/server";
import {
  loadTrending,
  refreshTrendingSoon,
} from "../../../lib/trending-server";
import { TRENDING_WINDOWS, type TrendingWindow } from "../../../lib/trending";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Trending markets for a window (24h by default). An older list is served
 * right away and refreshed after the response. */
export async function GET(request: Request) {
  const asked = new URL(request.url).searchParams.get("window");
  const window: TrendingWindow = TRENDING_WINDOWS.includes(
    asked as TrendingWindow,
  )
    ? (asked as TrendingWindow)
    : "24h";
  const { value, stale } = await loadTrending(request, window);
  if (stale) after(() => refreshTrendingSoon(request, window));
  return Response.json(value, {
    headers: {
      "Cache-Control": "public, s-maxage=30, stale-while-revalidate=60",
    },
  });
}
