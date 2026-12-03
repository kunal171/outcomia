"use client";

import Script from "next/script";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import {
  analyticsEnabled,
  GA_MEASUREMENT_ID,
  trackPageView,
} from "../lib/analytics";

const GTAG_URL = "https://www.googletagmanager.com/gtag/js";

/** Consent Mode v2 defaults: ad storage stays denied, analytics storage is on. */
const CONSENT_DEFAULTS = {
  ad_storage: "denied",
  ad_user_data: "denied",
  ad_personalization: "denied",
  analytics_storage: "granted",
} as const;

/** Where analytics cookies need opt-in (EEA, UK, Switzerland). Without a consent
 * banner, visitors here stay cookieless: GA gets only consent-mode pings. */
const OPT_IN_REGIONS = [
  "AT",
  "BE",
  "BG",
  "HR",
  "CY",
  "CZ",
  "DK",
  "EE",
  "FI",
  "FR",
  "DE",
  "GR",
  "HU",
  "IE",
  "IT",
  "LV",
  "LT",
  "LU",
  "MT",
  "NL",
  "PL",
  "PT",
  "RO",
  "SK",
  "SI",
  "ES",
  "SE",
  "IS",
  "LI",
  "NO",
  "GB",
  "CH",
];
const OPT_IN_DEFAULTS = {
  ...CONSENT_DEFAULTS,
  analytics_storage: "denied",
  region: OPT_IN_REGIONS,
};

/**
 * Runs before gtag.js: creates the command queue, sets consent defaults and
 * configures GA without its automatic page view, since routes are tracked below.
 */
function initScript(measurementId: string): string {
  return [
    "window.dataLayer = window.dataLayer || [];",
    "window.gtag = window.gtag || function gtag() { window.dataLayer.push(arguments); };",
    // The regional default comes first; for visitors in those regions it wins.
    `window.gtag("consent", "default", ${JSON.stringify(OPT_IN_DEFAULTS)});`,
    `window.gtag("consent", "default", ${JSON.stringify(CONSENT_DEFAULTS)});`,
    'window.gtag("js", new Date());',
    `window.gtag("config", ${JSON.stringify(measurementId)}, { send_page_view: false });`,
  ].join("\n");
}

/** Longest wait for a route's title before the page view is sent anyway. */
const TITLE_WAIT_MS = 1000;

/**
 * Calls `report` once the new route's title is in place. Streamed metadata can
 * set <title> after the route commits, so a title still equal to the previous
 * page's is given up to TITLE_WAIT_MS to change. Returns a cleanup function.
 */
function whenTitleSettles(previous: string | null, report: () => void) {
  // Next removes the old <title> before adding the new one, so an empty
  // title is a swap in progress, not the new page's title.
  const arrived = () => document.title !== "" && document.title !== previous;
  if (previous === null || arrived()) {
    report();
    return () => {};
  }
  let done = false;
  const finish = () => {
    if (done) return;
    done = true;
    observer.disconnect();
    window.clearTimeout(timer);
    report();
  };
  const observer = new MutationObserver(() => {
    if (arrived()) finish();
  });
  observer.observe(document.head, {
    subtree: true,
    childList: true,
    characterData: true,
  });
  const timer = window.setTimeout(finish, TITLE_WAIT_MS);
  return () => {
    done = true;
    observer.disconnect();
    window.clearTimeout(timer);
  };
}

/** Reports one page view per route change, once the init script has run and
 * the route's title has arrived. */
function RouteViews({ ready }: { ready: boolean }) {
  const pathname = usePathname();
  const reported = useRef<string | null>(null);
  const lastTitle = useRef<string | null>(null);
  useEffect(() => {
    if (!ready || reported.current === pathname) return;
    reported.current = pathname;
    return whenTitleSettles(lastTitle.current, () => {
      lastTitle.current = document.title;
      trackPageView(pathname);
    });
  }, [pathname, ready]);
  return null;
}

function AnalyticsScripts({ measurementId }: { measurementId: string }) {
  // next/script calls onReady around the moment it inserts the inline init
  // script; deferring one task guarantees window.gtag exists before the first
  // page view is queued.
  const [ready, setReady] = useState(false);
  return (
    <>
      <Script
        id="ga-init"
        strategy="afterInteractive"
        onReady={() => {
          window.setTimeout(() => setReady(true), 0);
        }}
      >
        {initScript(measurementId)}
      </Script>
      <Script
        id="ga-gtag"
        src={`${GTAG_URL}?id=${encodeURIComponent(measurementId)}`}
        strategy="afterInteractive"
      />
      <RouteViews ready={ready} />
    </>
  );
}

/** Mount once in the root layout. Renders nothing unless the measurement ID is valid. */
export function GoogleAnalytics() {
  if (!analyticsEnabled || !GA_MEASUREMENT_ID) return null;
  return <AnalyticsScripts measurementId={GA_MEASUREMENT_ID} />;
}
