"use client";
import Link from "next/link";
import { useI18n } from "../preferences-provider";

/** The GameDay pages: real matches, finished ones, callouts on any market,
 * and your challenges. */
export function GameDayTabs({
  active,
}: {
  active: "live" | "past" | "team" | "callouts" | "challenges";
}) {
  const { t } = useI18n();
  return (
    <nav className="gd-tabs" aria-label={t("GameDay sections")}>
      {(
        [
          ["live", "/gameday/live", "GameDay live"],
          ["past", "/gameday/past", "Past matches"],
          ["team", "/gameday/team", "Team picks"],
          ["callouts", "/gameday/callouts", "Callouts"],
          ["challenges", "/gameday/challenges", "My challenges"],
        ] as const
      ).map(([id, href, label]) => (
        <Link
          key={id}
          href={href}
          aria-current={active === id ? "page" : undefined}
        >
          {t(label)}
          {id === "team" && <span className="gd-tab-soon">{t("Soon")}</span>}
        </Link>
      ))}
    </nav>
  );
}
