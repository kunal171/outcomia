import { after } from "next/server";
import {
  loadTrending,
  refreshTrendingSoon,
} from "../../../lib/trending-server";
import { TRENDING_WINDOWS, type TrendingWindow } from "../../../lib/trending";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Trending markets for a window (24h by default). An older list is served
 * right away and refreshed after the response; the other windows are kept
 * ready too, so switching to one does not wait for a list to be computed. */
export async function GET(request: Request) {
  const asked = new URL(request.url).searchParams.get("window");
  const window: TrendingWindow = TRENDING_WINDOWS.includes(
    asked as TrendingWindow,
  )
    ? (asked as TrendingWindow)
    : "24h";
  const { value, stale } = await loadTrending(request, window);
  after(async () => {
    if (stale) await refreshTrendingSoon(request, window);
    for (const other of TRENDING_WINDOWS.filter((w) => w !== window)) {
      const kept = await loadTrending(request, other).catch(() => null);
      if (kept?.stale) await refreshTrendingSoon(request, other);
    }
  });
  return Response.json(value, {
    headers: {
      "Cache-Control": "public, s-maxage=30, stale-while-revalidate=60",
    },
  });
}
