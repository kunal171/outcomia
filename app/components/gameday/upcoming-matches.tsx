"use client";

import { useI18n } from "../preferences-provider";
import { TeamLogo } from "./team-logo";
import { useGameDayFixtureFeed } from "./use-fixtures";

export type TeamPickFixture = { id: string; title: string; kickoff: number };

export function UpcomingMatches({
  contests,
  onPick,
}: {
  contests: readonly TeamPickFixture[];
  onPick: (id: string) => void;
}) {
  const { t, locale } = useI18n();
  const { fixtures, failed } = useGameDayFixtureFeed("/api/gameday/upcoming");
  const now = Date.now();
  const matches = new Map(
    contests
      .filter((match) => match.kickoff > now)
      .map((match) => [
        match.id,
        {
          match,
          detail: null as NonNullable<typeof fixtures>[number] | null,
          ready: true,
        },
      ]),
  );
  for (const detail of fixtures ?? []) {
    const kickoff = detail.kickoff * 1000;
    if (kickoff <= now || (detail.status && detail.status.state !== "pre"))
      continue;
    const id = String(detail.fixtureId);
    const registered = matches.get(id);
    if (registered) {
      registered.detail = detail;
    } else {
      matches.set(id, {
        match: { id, kickoff, title: `${detail.home} v ${detail.away}` },
        detail,
        ready: false,
      });
    }
  }
  const upcoming = [...matches.values()].sort(
    (a, b) => a.match.kickoff - b.match.kickoff,
  );
  return (
    <section
      id="gd-upcoming-matches"
      className="gd-upcoming"
      aria-labelledby="gd-upcoming-title"
    >
      <h2 id="gd-upcoming-title" className="ui-h2">
        {t("Upcoming matches")}
      </h2>
      {upcoming.length > 0 ? (
        <ul className="gd-upcoming-list">
          {upcoming.map(({ match, detail, ready }) => (
            <li key={match.id} className="gd-upcoming-row">
              <div>
                <div className="gd-upcoming-name">
                  {detail && (detail.logos.home || detail.logos.away) && (
                    <span className="gd-upcoming-crests" aria-hidden="true">
                      <TeamLogo logo={detail.logos.home} />
                      <TeamLogo logo={detail.logos.away} />
                    </span>
                  )}
                  <strong>{match.title}</strong>
                </div>
                <p className="gd-note">
                  {detail?.competition && detail.competition !== "Football" && (
                    <>{detail.competition} · </>
                  )}
                  <time dateTime={new Date(match.kickoff).toISOString()}>
                    {new Date(match.kickoff).toLocaleString(locale, {
                      weekday: "short",
                      month: "short",
                      day: "numeric",
                      hour: "numeric",
                      minute: "2-digit",
                    })}
                  </time>
                  {detail?.sourceUrl && (
                    <>
                      {" "}
                      ·{" "}
                      <a
                        href={detail.sourceUrl}
                        target="_blank"
                        rel="noreferrer"
                      >
                        ESPN
                      </a>
                    </>
                  )}
                </p>
              </div>
              {ready ? (
                <button
                  type="button"
                  className="ui-btn ui-btn-primary"
                  onClick={() => onPick(match.id)}
                >
                  {t("Pick your team")}
                </button>
              ) : (
                <span className="gd-note">{t("Team picks not open")}</span>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="gd-note" role="status">
          {failed
            ? t("The match schedule is unavailable right now.")
            : fixtures
              ? t("No upcoming matches are listed yet.")
              : t("Loading upcoming matches…")}
        </p>
      )}
    </section>
  );
}
