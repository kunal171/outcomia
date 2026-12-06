/**
 * Google Analytics 4 helpers. Every call is safe anywhere: it does nothing on
 * the server, without a valid measurement ID, or before gtag has loaded, and
 * it never throws. Wallet addresses, signatures and emails never reach GA:
 * keys and values are sanitized here, and page URLs keep only route words.
 */

export type AnalyticsEvent =
  | "page_view"
  | "wallet_connected"
  | "transaction_submitted"
  | "transaction_confirmed"
  | "transaction_failed"
  | "faucet_claimed"
  | "cta_clicked";

export type AnalyticsParams = Record<
  string,
  string | number | boolean | undefined
>;

export type Gtag = (command: string, ...args: unknown[]) => void;

declare global {
  interface Window {
    gtag?: Gtag;
    dataLayer?: unknown[];
  }
}

/** GA4 measurement IDs look like G-XXXXXXXXXX. */
const MEASUREMENT_ID_PATTERN = /^G-[A-Z0-9]{4,}$/;
/** GA4 limit for one parameter value. */
const MAX_VALUE_LENGTH = 100;
/** Keys that carry identifiers or contact details; dropped whatever the value. */
const SENSITIVE_KEY =
  /address|wallet_address|pubkey|public_key|signature|email|party/i;
/**
 * A run of 32 or more base58 characters is a Solana address (32-44) or a
 * transaction signature (64-88), so any value containing one is dropped.
 * Base58 has no 0, O, I or l.
 */
const BASE58_RUN = /[1-9A-HJ-NP-Za-km-z]{32,}/;
/** A Canton party ID: a name, "::", then a hex fingerprint. */
const PARTY_ID = /::[0-9a-f]{16,}/i;
/** An email address. */
const EMAIL = /[^\s@]+@[^\s@]+\.[^\s@]+/;
/** Static route words of the app. Any other path segment is an identifier. */
const ROUTE_WORDS = new Set([
  "admin",
  "app",
  "c",
  "callouts",
  "canton",
  "clubs",
  "coming-soon",
  "contact",
  "creators",
  "d",
  "design",
  "disputes",
  "edit",
  "esports",
  "faq",
  "faucet",
  "find-markets",
  "gameday",
  "get-started",
  "guide",
  "leaderboard",
  "live",
  "manage",
  "markets",
  "multi",
  "multi-outcome",
  "new",
  "open",
  "orders",
  "positions",
  "predictions",
  "resolution",
  "settings",
  "spot",
  "stats",
  "terms",
  "test-funds",
  "track-record",
  "trade",
  "trending",
  "u",
  "wallet",
  "welcome",
]);

/** The measurement ID when it is well formed, otherwise null. */
export function parseMeasurementId(raw: string | undefined): string | null {
  const id = raw?.trim() ?? "";
  return MEASUREMENT_ID_PATTERN.test(id) ? id : null;
}

export const GA_MEASUREMENT_ID = parseMeasurementId(
  process.env.NEXT_PUBLIC_GA_MEASUREMENT_ID,
);
export const analyticsEnabled = GA_MEASUREMENT_ID !== null;

/** A text value without identifiers, capped at the GA4 length limit. Values
 * holding an address, signature, party ID or email are dropped whole. */
function cleanText(value: string): string | undefined {
  return BASE58_RUN.test(value) || PARTY_ID.test(value) || EMAIL.test(value)
    ? undefined
    : value.slice(0, MAX_VALUE_LENGTH);
}

/** Event parameters that are safe to send: no identifiers, no long text. */
export function sanitizeParams(
  params: AnalyticsParams = {},
): Record<string, string | number | boolean> {
  const clean: Record<string, string | number | boolean> = {};
  for (const key of Object.keys(params)) {
    if (SENSITIVE_KEY.test(key)) continue;
    const value = params[key];
    if (typeof value === "string") {
      const text = cleanText(value);
      if (text !== undefined) clean[key] = text;
    } else if (
      typeof value === "boolean" ||
      (typeof value === "number" && Number.isFinite(value))
    ) {
      clean[key] = value;
    }
  }
  return clean;
}

/** A pathname with every identifier masked, for example /predictions/:id. */
export function sanitizePagePath(pathname: string): string {
  return (
    pathname
      .split("/")
      .map((segment) =>
        segment === "" || ROUTE_WORDS.has(segment) ? segment : ":id",
      )
      .join("/") || "/"
  );
}

/** Origin and masked path of a URL, without query string or hash. */
function sanitizedUrl(href: string): string | undefined {
  try {
    const url = new URL(href);
    return `${url.origin}${sanitizePagePath(url.pathname)}`;
  } catch {
    return undefined;
  }
}

/**
 * GA attaches the raw page URL, referrer and title to every hit, and those can
 * carry addresses. Replace them with sanitized values on every event.
 */
function pageContext(): AnalyticsParams {
  const context: AnalyticsParams = {};
  const location = sanitizedUrl(window.location.href);
  if (location) context.page_location = location;
  const referrer = document.referrer
    ? sanitizedUrl(document.referrer)
    : undefined;
  if (referrer) context.page_referrer = referrer;
  const title = cleanText(document.title);
  if (title) context.page_title = title;
  return context;
}

/** Sends one GA4 event. A no-op unless analytics is enabled and gtag exists. */
export function trackEvent(
  name: AnalyticsEvent,
  params?: AnalyticsParams,
): void {
  if (!analyticsEnabled || typeof window === "undefined") return;
  try {
    const gtag = window.gtag;
    if (typeof gtag !== "function") return;
    gtag("event", name, { ...pageContext(), ...sanitizeParams(params) });
  } catch (error) {
    if (process.env.NODE_ENV === "development")
      console.warn(`Analytics event "${name}" was not sent.`, error);
  }
}

/** One page view for the route at `pathname`: pass the pathname, never a query string. */
export function trackPageView(pathname: string): void {
  syncPageContext();
  trackEvent("page_view", { page_path: sanitizePagePath(pathname) });
}

/**
 * Sets the sanitized URL, referrer and title as tag defaults, so hits GA
 * collects on its own (enhanced measurement: scrolls, outbound clicks, file
 * downloads) carry masked values instead of raw addresses.
 */
export function syncPageContext(): void {
  if (!analyticsEnabled || typeof window === "undefined") return;
  try {
    const gtag = window.gtag;
    if (typeof gtag === "function") gtag("set", pageContext());
  } catch (error) {
    if (process.env.NODE_ENV === "development")
      console.warn("Analytics page context was not set.", error);
  }
}

/** A call to action was clicked. `location` names where it sits, e.g. "landing_hero". */
export function trackCta(location: string): void {
  trackEvent("cta_clicked", { location });
}
