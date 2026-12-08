"use client";

import { useI18n } from "../preferences-provider";
import { TeamLogo } from "./team-logo";
import { useGameDayFixtureFeed } from "./use-fixtures";

export type TeamPickFixture = { id: string; title: string; kickoff: number };

export type TeamPickSchedule = TeamPickFixture & { competition: string };

export function UpcomingMatches({
  contests,
  schedule,
  onPick,
}: {
  contests: readonly TeamPickFixture[];
  schedule: readonly TeamPickSchedule[];
  onPick: (id: string) => void;
}) {
  // The worker's fixture IDs are provider-specific. Keep one source for
  // upcoming rows when managed fixtures are present.
  if (schedule.length) {
    const ready = new Set(contests.map(({ id }) => id));
    return (
      <MatchList
        matches={schedule
          .filter(({ kickoff }) => kickoff > Date.now())
          .map((match) => ({
            match,
            competition: match.competition,
            detail: null,
            ready: ready.has(match.id),
            managed: true,
          }))}
        onPick={onPick}
      />
    );
  }
  return <EspnMatches contests={contests} onPick={onPick} />;
}

function EspnMatches({
  contests,
  onPick,
}: {
  contests: readonly TeamPickFixture[];
  onPick: (id: string) => void;
}) {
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
    <MatchList
      matches={upcoming.map((row) => ({
        ...row,
        competition: row.detail?.competition,
        managed: false,
      }))}
      onPick={onPick}
      failed={failed}
      loading={!fixtures}
    />
  );
}

type MatchRow = {
  match: TeamPickFixture;
  detail:
    | NonNullable<ReturnType<typeof useGameDayFixtureFeed>["fixtures"]>[number]
    | null;
  competition?: string;
  managed: boolean;
  ready: boolean;
};

function MatchList({
  matches,
  onPick,
  failed = false,
  loading = false,
}: {
  matches: MatchRow[];
  onPick: (id: string) => void;
  failed?: boolean;
  loading?: boolean;
}) {
  const { t, locale } = useI18n();
  return (
    <section
      id="gd-upcoming-matches"
      className="gd-upcoming"
      aria-labelledby="gd-upcoming-title"
    >
      <h2 id="gd-upcoming-title" className="ui-h2">
        {t("Upcoming matches")}
      </h2>
      {matches.length > 0 ? (
        <ul className="gd-upcoming-list">
          {matches.map(({ match, detail, competition, managed, ready }) => (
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
                  {competition && competition !== "Football" && (
                    <>{competition} · </>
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
                <div className="ui-actions">
                  {managed && (
                    <span className="gd-note">{t("Lineups confirmed")}</span>
                  )}
                  <button
                    type="button"
                    className="ui-btn ui-btn-primary"
                    onClick={() => onPick(match.id)}
                  >
                    {t("Pick your team")}
                  </button>
                </div>
              ) : (
                <span className="gd-note">
                  {t(
                    managed
                      ? "Waiting for confirmed lineups"
                      : "Team picks not open",
                  )}
                </span>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="gd-note" role="status">
          {failed
            ? t("The match schedule is unavailable right now.")
            : loading
              ? t("Loading upcoming matches…")
              : t("No upcoming matches are listed yet.")}
        </p>
      )}
    </section>
  );
}
