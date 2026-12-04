"use client";
/** Esports preview: what is coming, with no live data. Open without a wallet;
 * a connected wallet sees it inside the app. */
import Link from "next/link";
import type { CSSProperties } from "react";
import { AppHeader } from "../app-header";
import { useNetworkWallet } from "../network-wallet-provider";
import { NetworkHeader } from "../network-workspace";
import { useI18n } from "../preferences-provider";
import { useReveal } from "../ui/use-reveal";
import { MiniGames } from "./mini-games";
import { EsportsArena } from "./arena";
import { GENRE_GLYPHS } from "./game-art";
import { Bracket, GamesGrid, SeriesTimeline } from "./sections";

function Content() {
  const { t } = useI18n();
  const root = useReveal<HTMLDivElement>();
  return (
    <div className="es" ref={root}>
      <header className="es-hero">
        <div className="es-hero-copy">
          <p className="ui-eyebrow">
            {t("Esports")}{" "}
            <span className="ui-badge ui-badge-accent">{t("Coming soon")}</span>
          </p>
          <h1 className="es-title">
            {t("Every round,")} <span>{t("on the order book.")}</span>
          </h1>
          <p className="ui-lead">
            {t(
              "Esports markets are coming to Outcomia. Trade the series, each map and the moments in between, with markets that lock before the action.",
            )}
          </p>
          <div className="ui-actions es-actions">
            <a className="ui-btn ui-btn-primary" href="#es-games">
              {t("Browse games")}
            </a>
            <a className="ui-btn" href="#es-series">
              {t("See how it works")}
            </a>
            <Link className="ui-btn" href="/predictions">
              {t("Explore markets")}
            </Link>
          </div>
        </div>
        <div className="es-hero-art">
          <EsportsArena />
          <p className="gd-note">
            {t("Demo with invented teams and players. Nothing here trades.")}
          </p>
        </div>
      </header>

      <section
        id="es-games"
        className="gd-section"
        aria-labelledby="es-games-title"
      >
        <div className="gd-section-head" data-reveal>
          <h2 id="es-games-title" className="ui-h2">
            {t("Games we plan to list")}
          </h2>
          <p className="ui-lead">
            {t(
              "Shooters, MOBAs, battle royales, fighting games and more. Each game gets markets that fit how it is played.",
            )}
          </p>
        </div>
        <GamesGrid />
      </section>

      <section
        id="es-series"
        className="gd-section"
        aria-labelledby="es-series-title"
        data-reveal
      >
        <div className="gd-section-head">
          <h2 id="es-series-title" className="ui-h2">
            {t("Markets that lock map by map")}
          </h2>
          <p className="ui-lead">
            {t(
              "A series has a market for the winner and one for each map. Each one locks when its map starts and settles when it ends. Tap a stage or let it play.",
            )}
          </p>
        </div>
        <SeriesTimeline />
      </section>

      <section
        className="gd-section"
        aria-labelledby="es-bracket-title"
        data-reveal
      >
        <div className="gd-section-head">
          <h2 id="es-bracket-title" className="ui-h2">
            {t("Follow the whole bracket")}
          </h2>
          <p className="ui-lead">
            {t(
              "Every match in a tournament gets its own market, and each result moves the bracket on.",
            )}
          </p>
        </div>
        <Bracket />
      </section>

      <section className="gd-section" data-reveal>
        <MiniGames />
      </section>

      <section className="gd-section gd-final" data-reveal>
        <div className="es-glyphs" aria-hidden="true">
          {GENRE_GLYPHS.map((d, i) => (
            <span key={d} style={{ "--i": i } as CSSProperties}>
              <svg viewBox="0 0 48 48">
                <path d={d} />
              </svg>
            </span>
          ))}
        </div>
        <h2 className="ui-h2">{t("Esports after GameDay.")}</h2>
        <p className="gd-note">{t("Planned features. Details may change.")}</p>
      </section>
    </div>
  );
}

export function EsportsPage() {
  const { chain } = useNetworkWallet();
  if (chain === "solana")
    return (
      <div className="app-shell">
        <AppHeader />
        <main className="route-shell">
          <Content />
        </main>
      </div>
    );
  return (
    <div className="ui-standalone gd-standalone">
      <div className="entry-shell">
        <NetworkHeader />
        <main>
          <Content />
        </main>
      </div>
    </div>
  );
}
