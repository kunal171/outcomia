"use client";
import { useEffect } from "react";

/** Tells Trending that someone opened this market. Counted once per visitor
 * per half hour on the server; failures are ignored. */
export function TrendingViewBeacon({ market }: { market: string }) {
  useEffect(() => {
    const timer = setTimeout(() => {
      void fetch("/api/trending/view", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ market }),
        keepalive: true,
      }).catch(() => undefined);
    }, 1500);
    return () => clearTimeout(timer);
  }, [market]);
  return null;
}
