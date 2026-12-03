"use client";
import Link from "next/link";
import { useI18n } from "../preferences-provider";

/** The GameDay pages: real matches, callouts on any market, and your
 * challenges. */
export function GameDayTabs({
  active,
}: {
  active: "live" | "callouts" | "challenges";
}) {
  const { t } = useI18n();
  return (
    <nav className="gd-tabs" aria-label={t("GameDay sections")}>
      {(
        [
          ["live", "/gameday/live", "GameDay live"],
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
        </Link>
      ))}
    </nav>
  );
}
