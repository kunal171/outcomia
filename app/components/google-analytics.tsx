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

/**
 * Runs before gtag.js: creates the command queue, sets consent defaults and
 * configures GA without its automatic page view, since routes are tracked below.
 */
function initScript(measurementId: string): string {
  return [
    "window.dataLayer = window.dataLayer || [];",
    "window.gtag = window.gtag || function gtag() { window.dataLayer.push(arguments); };",
    `window.gtag("consent", "default", ${JSON.stringify(CONSENT_DEFAULTS)});`,
    'window.gtag("js", new Date());',
    `window.gtag("config", ${JSON.stringify(measurementId)}, { send_page_view: false });`,
  ].join("\n");
}

/** Reports one page view per route change, once the init script has run. */
function RouteViews({ ready }: { ready: boolean }) {
  const pathname = usePathname();
  const reported = useRef<string | null>(null);
  useEffect(() => {
    if (!ready || reported.current === pathname) return;
    reported.current = pathname;
    trackPageView(pathname);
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
