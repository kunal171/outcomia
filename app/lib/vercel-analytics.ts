import type { BeforeSendEvent } from "@vercel/analytics/react";

// Only public pages enter Vercel Analytics. Add new routes here after reviewing
// what their URLs contain, including any dynamic segments.
const PUBLIC_PAGES = new Set([
  "/",
  "/about",
  "/app",
  "/canton/markets",
  "/contact",
  "/esports",
  "/gameday",
  "/gameday/callouts",
  "/gameday/live",
  "/gameday/past",
  "/gameday/team",
  "/guide",
  "/leaderboard",
  "/markets",
  "/predictions",
  "/predictions/multi",
  "/stats",
  "/terms",
  "/trending",
]);

const PUBLIC_DETAIL_PAGES = [
  [/^\/predictions\/(?!new$|multi$)[^/]+$/, "/predictions/[address]"],
  [/^\/predictions\/multi\/(?!new$)[^/]+$/, "/predictions/multi/[address]"],
  [/^\/markets\/(?!new$)[^/]+$/, "/markets/[address]"],
  [/^\/canton\/markets\/[^/]+$/, "/canton/markets/[marketId]"],
  [/^\/gameday\/match\/[^/]+$/, "/gameday/match/[fixture]"],
  [/^\/guide\/[^/]+$/, "/guide/[slug]"],
] as const;

/** Return a public route pattern without any market or visitor identifier. */
export function vercelAnalyticsPath(pathname: string): string | null {
  if (PUBLIC_PAGES.has(pathname)) return pathname;
  return PUBLIC_DETAIL_PAGES.find(([pattern]) => pattern.test(pathname))?.[1] ?? null;
}

/** Strip URL extras and drop views when the browser retained a full referrer. */
export function vercelPageView(
  event: BeforeSendEvent,
  origin: string,
  referrer: string,
): BeforeSendEvent | null {
  if (event.type !== "pageview") return null;
  try {
    if (referrer) {
      const referringOrigin = new URL(referrer).origin;
      if (referrer !== referringOrigin && referrer !== `${referringOrigin}/`) {
        return null;
      }
    }

    const url = new URL(event.url, origin);
    if (url.origin !== origin) return null;
    const path = vercelAnalyticsPath(url.pathname);
    return path ? { type: "pageview", url: `${origin}${path}` } : null;
  } catch {
    return null;
  }
}
