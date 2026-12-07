"use client";
/** The part of GameDay that works today: real devnet matches you can call. */
import Link from "next/link";
import { useEffect, useState } from "react";
import {
  fixtureStage,
  isPastFixture,
  type FixtureStage,
} from "../../lib/gameday-fixtures";
import { useI18n } from "../preferences-provider";
import { TeamLogo } from "./team-logo";
import { useGameDayFixtures } from "./use-fixtures";

/** The time in Unix seconds, updated every 15 seconds so a card moves from
 * open to in play without a reload. */
function useNow() {
  const [now, setNow] = useState(() => Date.now() / 1000);
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now() / 1000), 15_000);
    return () => window.clearInterval(id);
  }, []);
  return now;
}

export function LiveFixtures() {
  const { t, locale } = useI18n();
  const now = useNow();
  const fixtures = useGameDayFixtures();
  const upcoming = (fixtures ?? []).filter((f) => !isPastFixture(f, now));
  if (!fixtures) return null;
  if (!upcoming.length)
    return fixtures.length ? (
      <section id="gd-live" className="gd-section gd-live">
        <p className="gd-note">
          {t("No matches on the list right now.")}{" "}
          <Link href="/gameday/past">{t("See past matches")}</Link>
        </p>
      </section>
    ) : null;
  const badge: Record<FixtureStage, [string, string] | null> = {
    open: null,
    closed: ["ui-badge-warn", t("Trading closed")],
    "in-play": ["ui-badge-no gd-in-play", t("In play")],
    "full-time": ["", t("Full time")],
  };
  const note: Record<Exclude<FixtureStage, "open">, string> = {
    closed: t("Trading closed before kickoff."),
    "in-play": t("Trading is closed. The market settles after full time."),
    "full-time": t(
      "The result is proposed with evidence, then open to dispute before payouts.",
    ),
  };
  return (
    <section
      id="gd-live"
      className="gd-section gd-live"
      aria-labelledby="gd-live-title"
    >
      <div className="gd-section-head">
        <p className="ui-eyebrow">
          <span className="ui-badge ui-badge-yes">{t("Live on devnet")}</span>
        </p>
        <h2 id="gd-live-title" className="ui-h2">
          {t("Call it. Send it. Settle it.")}
        </h2>
        <p className="ui-lead">
          {t(
            "Pick a side on a real match and send the link to a friend. If they take the other side, you are both in, on the public order book.",
          )}
        </p>
      </div>
      <div className="gd-live-grid">
        {upcoming.map((f) => {
          const stage = fixtureStage(f, now);
          const status = badge[stage];
          // GameDay live opens at kickoff, for matches with live markets.
          const liveButton = !f.live ? null : stage === "open" ||
            stage === "closed" ? (
            <button
              type="button"
              className="ui-btn gd-live-button"
              disabled
              title={t("Opens at kickoff")}
            >
              {t("GameDay live")}
            </button>
          ) : (
            <Link
              className={`ui-btn gd-live-button${stage === "in-play" ? " ui-btn-primary" : ""}`}
              href={`/gameday/match/${f.fixtureId}`}
            >
              {t("GameDay live")}
            </Link>
          );
          return (
            <article
              key={f.fixtureId}
              className="ui-card gd-fixture"
              data-stage={stage}
            >
              <div className="gd-fixture-head">
                <p className="ui-eyebrow">{f.competition}</p>
                {status && (
                  <span className={`ui-badge ${status[0]}`}>
                    {status[1]}
                    {stage === "in-play" &&
                      f.status?.clock &&
                      ` · ${f.status.clock}`}
                  </span>
                )}
              </div>
              <h3 className="gd-teams">
                {(["home", "away"] as const).map((side, i) => (
                  <span key={side} className="gd-team">
                    <TeamLogo logo={f.logos[side]} />
                    <span className="gd-team-name">
                      {side === "home" ? f.home : f.away}
                    </span>
                    {f.status && f.status.state !== "pre" && (
                      <span className="gd-team-score">{f.status[side]}</span>
                    )}
                    {i === 0 && <span className="sr-only"> v </span>}
                  </span>
                ))}
              </h3>
              <p className="gd-note">
                {new Date(f.kickoff * 1000).toLocaleString(locale, {
                  weekday: "short",
                  day: "numeric",
                  month: "short",
                  hour: "2-digit",
                  minute: "2-digit",
                })}
              </p>
              {f.markets.map((m, i) => (
                <div key={m.address} className="gd-fixture-market">
                  <span>{t(m.label)}</span>
                  {stage !== "open" && <p className="gd-note">{note[stage]}</p>}
                  <div className="ui-actions">
                    {stage === "open" ? (
                      <>
                        <Link
                          className="ui-btn ui-btn-primary"
                          href={`/c/new?market=${m.address}`}
                        >
                          {t("Call a friend")}
                        </Link>
                        <Link
                          className="ui-btn"
                          href={`/predictions/${m.address}`}
                        >
                          {t("Trade")}
                        </Link>
                      </>
                    ) : (
                      <Link
                        className="ui-btn"
                        href={`/predictions/${m.address}`}
                      >
                        {t("View market")}
                      </Link>
                    )}
                    {i === f.markets.length - 1 && liveButton}
                  </div>
                </div>
              ))}
              {f.markets.length === 0 && liveButton && (
                <div className="gd-fixture-market">
                  <span>{t("GameDay live")}</span>
                  <div className="ui-actions">{liveButton}</div>
                </div>
              )}
            </article>
          );
        })}
      </div>
    </section>
  );
}
