import { PASSKEYS_ENABLED } from "./auth/passkey";

/** The app entry: choose a wallet, then a network workspace. */
export const APP_HOME = "/app";

/** Pages anyone may read; a connected wallet sees them inside the app.
 * Callout and challenge links must open for whoever receives them. */
const OPEN_ROUTES = new Set([
  "/gameday",
  "/gameday/live",
  "/gameday/past",
  "/gameday/team",
  "/gameday/callouts",
  "/gameday/challenges",
  "/esports",
  "/trending",
  "/stats",
  "/terms",
  "/contact",
]);
export const isPasskeyRoute = (path: string) =>
  PASSKEYS_ENABLED && (path === "/wallet/access" || path === "/sign-in/passkey");
const isMobileMarketRoute = (path: string) =>
  path === "/predictions" || /^\/predictions\/[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(path);
export const isOpenRoute = (path: string) =>
  isPasskeyRoute(path) ||
  OPEN_ROUTES.has(path) ||
  path.startsWith("/gameday/match/") ||
  path.startsWith("/c/") ||
  path.startsWith("/d/") ||
  path === "/guide" ||
  path.startsWith("/guide/");

/** Share the same route list between the sidebar and the workspace boundary. */
export const supportsPasskey = (path: string) =>
  isOpenRoute(path) ||
  isMobileMarketRoute(path) ||
  path === "/profile" ||
  path === "/leaderboard" ||
  /^\/u\/[^/]+(?:\/edit)?$/.test(path);

const LIVE_INDEXER_ROOTS = new Set([
  "admin", "c", "clubs", "d", "markets", "orders", "predictions", "profile",
  "u", "wallet",
]);

/** Only screens that consume market or account revisions keep a live stream. */
export function usesLiveIndexer(path: string): boolean {
  return LIVE_INDEXER_ROOTS.has(path.split("/")[1]) && path !== "/wallet/access";
}
