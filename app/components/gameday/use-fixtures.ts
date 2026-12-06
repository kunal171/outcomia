"use client";
/** GameDay's matches from /api/gameday/fixtures, refreshed every minute.
 * Null until the first answer; a failed refresh keeps the last list. */
import { useEffect, useState } from "react";
import type { Fixture } from "../../lib/gameday-fixtures";

const REFRESH_MS = 60_000;

export function useGameDayFixtures() {
  const [fixtures, setFixtures] = useState<Fixture[] | null>(null);
  useEffect(() => {
    let stopped = false;
    const load = async () => {
      try {
        const r = await fetch("/api/gameday/fixtures");
        if (!r.ok) return;
        const body = (await r.json()) as { fixtures: Fixture[] };
        if (!stopped) setFixtures(body.fixtures);
      } catch {
        // Keep the last list; the next refresh tries again.
      }
    };
    void load();
    const id = window.setInterval(load, REFRESH_MS);
    return () => {
      stopped = true;
      window.clearInterval(id);
    };
  }, []);
  return fixtures;
}
