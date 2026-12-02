"use client";
import Link from "next/link";
import { useI18n } from "../preferences-provider";

/** The two GameDay pages: real matches, and callouts on any market. */
export function GameDayTabs({ active }: { active: "live" | "callouts" }) {
  const { t } = useI18n();
  return (
    <nav className="gd-tabs" aria-label={t("GameDay sections")}>
      {(
        [
          ["live", "/gameday/live", "GameDay live"],
          ["callouts", "/gameday/callouts", "Callouts"],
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
