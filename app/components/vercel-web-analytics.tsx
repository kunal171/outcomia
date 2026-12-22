"use client";

import { Analytics, type BeforeSendEvent } from "@vercel/analytics/react";
import { usePathname } from "next/navigation";
import { vercelAnalyticsPath, vercelPageView } from "@/lib/vercel-analytics";

function beforeSend(event: BeforeSendEvent) {
  return vercelPageView(event, window.location.origin, document.referrer);
}

export function VercelWebAnalytics() {
  const pathname = usePathname();
  const route = pathname ? vercelAnalyticsPath(pathname) : null;
  if (!route) return null;

  // Setting the route disables automatic tracking. Supply the reviewed route
  // pattern as both dimensions so the SDK never sees a raw detail path.
  // Key by pathname so navigating between two markets counts as a new view.
  return (
    <Analytics
      key={pathname}
      framework="next"
      basePath={process.env.NEXT_PUBLIC_VERCEL_OBSERVABILITY_BASEPATH}
      configString={process.env.NEXT_PUBLIC_VERCEL_OBSERVABILITY_CLIENT_CONFIG}
      route={route}
      path={route}
      beforeSend={beforeSend}
    />
  );
}
