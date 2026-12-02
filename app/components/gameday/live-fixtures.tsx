"use client";
/** The part of GameDay that works today: real devnet matches you can call. */
import Link from "next/link";
import { FIXTURES } from "../../lib/gameday-fixtures";
import { useI18n } from "../preferences-provider";

export function LiveFixtures() {
  const { t, locale } = useI18n();
  const now = Date.now() / 1000;
  const upcoming = FIXTURES.filter((f) => f.kickoff > now - 3 * 3600);
  if (!upcoming.length) return null;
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
        {upcoming.map((f) => (
          <article key={`${f.home}-${f.away}`} className="ui-card gd-fixture">
            <p className="ui-eyebrow">{f.competition}</p>
            <h3>{`${f.home} v ${f.away}`}</h3>
            <p className="gd-note">
              {new Date(f.kickoff * 1000).toLocaleString(locale, {
                weekday: "short",
                day: "numeric",
                month: "short",
                hour: "2-digit",
                minute: "2-digit",
              })}
            </p>
            {f.markets.map((m) => (
              <div key={m.address} className="gd-fixture-market">
                <span>{t(m.label)}</span>
                <div className="ui-actions">
                  <Link
                    className="ui-btn ui-btn-primary"
                    href={`/c/new?market=${m.address}`}
                  >
                    {t("Call a friend")}
                  </Link>
                  <Link className="ui-btn" href={`/predictions/${m.address}`}>
                    {t("Trade")}
                  </Link>
                </div>
              </div>
            ))}
          </article>
        ))}
      </div>
    </section>
  );
}
