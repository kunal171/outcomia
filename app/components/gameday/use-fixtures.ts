"use client";
/** GameDay's matches from /api/gameday/fixtures, refreshed every minute.
 * Null until the first answer; a failed refresh keeps the last list. */
import { useEffect, useState } from "react";
import type { Fixture } from "../../lib/gameday-fixtures";

const REFRESH_MS = 60_000;

export function useGameDayFixtures() {
  return useGameDayFixtureFeed().fixtures;
}

export function useGameDayFixtureFeed(endpoint = "/api/gameday/fixtures") {
  const [fixtures, setFixtures] = useState<Fixture[] | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    const load = async () => {
      try {
        const r = await fetch(endpoint, {
          signal: controller.signal,
        });
        if (!r.ok) throw new Error("Fixture feed unavailable");
        const body = (await r.json()) as { fixtures: Fixture[] };
        if (!controller.signal.aborted) {
          setFixtures(body.fixtures);
          setFailed(false);
        }
      } catch {
        if (!controller.signal.aborted) setFailed(true);
        // Keep the last successful list while the next refresh retries.
      }
    };
    void load();
    const id = window.setInterval(load, REFRESH_MS);
    return () => {
      controller.abort();
      window.clearInterval(id);
    };
  }, [endpoint]);
  return { fixtures, failed };
}
