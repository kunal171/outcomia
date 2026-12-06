"use client";
/** GameDay preview: what is coming, with no live data. Open without a wallet;
 * a connected wallet sees it inside the app. */
import Link from "next/link";
import type { CSSProperties, ReactNode } from "react";
import { AppHeader } from "../app-header";
import { useNetworkWallet } from "../network-wallet-provider";
import { NetworkHeader } from "../network-workspace";
import { useI18n } from "../preferences-provider";
import { useReveal } from "../ui/use-reveal";
import {
  ClubMatchArt,
  MatchPageArt,
  OneBookArt,
  ResultArt,
  SportIcons,
} from "./gameday-art";
import { PenaltyGame, QuestionStrip } from "./extras";
import { GameDayTabs } from "./gameday-tabs";
import { LiveFixtures } from "./live-fixtures";
import { MatchClock } from "./match-clock";
import { StadiumArt } from "./stadium";

function Content() {
  const { t } = useI18n();
  const root = useReveal<HTMLDivElement>();
  const cards: { title: string; body: string; art: ReactNode }[] = [
    {
      title: t("Match pages"),
      body: t(
        "One page per match: every market, your positions and a timeline.",
      ),
      art: <MatchPageArt />,
    },
    {
      title: t("Every outcome in one book"),
      body: t("Home, draw and away trade together, so liquidity is not split."),
      art: <OneBookArt />,
    },
    {
      title: t("Club GameDay"),
      body: t("Clubs will run their own match markets for their members."),
      art: <ClubMatchArt />,
    },
    {
      title: t("Results you can check"),
      body: t("Published rules, a review window and disputes before payout."),
      art: <ResultArt />,
    },
  ];
  return (
    <div className="gd" ref={root}>
      <GameDayTabs active="live" />
      <header className="gd-hero">
        <div className="gd-hero-copy">
          <p className="ui-eyebrow">
            {t("GameDay")}{" "}
            <span className="ui-badge ui-badge-accent">{t("Coming soon")}</span>
          </p>
          <h1 className="gd-title">{t("Match day, on the order book.")}</h1>
          <p className="ui-lead">
            {t(
              "Sports markets are coming to Outcomia. Trade before the whistle, follow the match, and collect once the result is confirmed.",
            )}
          </p>
          <div className="ui-actions gd-actions">
            <a className="ui-btn ui-btn-primary" href="#gd-live">
              {t("Call a friend")}
            </a>
            <a className="ui-btn" href="#gd-clock">
              {t("See how it works")}
            </a>
            <Link className="ui-btn" href="/predictions">
              {t("Explore markets")}
            </Link>
          </div>
        </div>
        <div className="gd-hero-art">
          <StadiumArt />
          <p className="gd-note">
            {t(
              "Demo with invented clubs. Questions that open during a match are planned for a later stage.",
            )}
          </p>
        </div>
      </header>

      <LiveFixtures />

      <section
        id="gd-clock"
        className="gd-section"
        aria-labelledby="gd-clock-title"
        data-reveal
      >
        <div className="gd-section-head">
          <h2 id="gd-clock-title" className="ui-h2">
            {t("Lock before the action")}
          </h2>
          <p className="ui-lead">
            {t(
              "Every market closes before the part of the match it predicts, so nobody can trade on a goal they have already seen. Drag the clock to try it.",
            )}
          </p>
        </div>
        <MatchClock />
      </section>

      <QuestionStrip />

      <section className="gd-section" aria-labelledby="gd-build-title">
        <div className="gd-section-head" data-reveal>
          <h2 id="gd-build-title" className="ui-h2">
            {t("What we are building")}
          </h2>
        </div>
        <div className="gd-grid">
          {cards.map((card, i) => (
            <article
              key={card.title}
              className="gd-card"
              data-reveal
              style={{ "--reveal-index": i } as CSSProperties}
            >
              <div className="gd-card-stage">{card.art}</div>
              <div className="gd-card-body">
                <h3>{card.title}</h3>
                <p>{card.body}</p>
              </div>
            </article>
          ))}
        </div>
      </section>

      <section className="gd-section" data-reveal>
        <PenaltyGame />
      </section>

      <section className="gd-section gd-final" data-reveal>
        <SportIcons />
        <h2 className="ui-h2">{t("Football first. More sports later.")}</h2>
        <p className="gd-note">{t("Planned features. Details may change.")}</p>
      </section>
    </div>
  );
}

export function GameDayPage() {
  return (
    <GameDayShell>
      <Content />
    </GameDayShell>
  );
}

/** Inside the app for a connected Solana wallet; standalone otherwise. */
export function GameDayShell({ children }: { children: ReactNode }) {
  const { chain } = useNetworkWallet();
  if (chain === "solana")
    return (
      <div className="app-shell">
        <AppHeader />
        <main className="route-shell">{children}</main>
      </div>
    );
  return (
    <div className="ui-standalone gd-standalone">
      <div className="entry-shell">
        <NetworkHeader />
        <main>{children}</main>
      </div>
    </div>
  );
}
