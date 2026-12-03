"use client";
import { CANTON_ENABLED } from "../../lib/canton-enabled";
import Link from "next/link";
import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { BrandMark } from "../workspace-brand";
import { DisplayPreferences } from "../display-preferences";
import { useI18n } from "../preferences-provider";
import { StadiumArt } from "../gameday/stadium";
import { useReveal } from "../ui/use-reveal";
import { APP_HOME } from "../network-workspace";
import { trackCta } from "../../lib/analytics";

const topics = [
  "Elections",
  "Football",
  "Crypto",
  "Interest rates",
  "Weather",
  "Box office",
  "AI",
  "Earnings",
  "Esports",
  "Science",
];

type Feature = {
  title: string;
  body: string;
  art: ReactNode;
  wide?: boolean;
  soon?: boolean;
};

interface LaunchButtonProps {
  /** Where the button sits, reported with the cta_clicked event. */
  location:
    | "landing_nav"
    | "landing_hero"
    | "landing_features"
    | "landing_final";
  large?: boolean;
}

function LaunchButton({ location, large = false }: LaunchButtonProps) {
  const { t } = useI18n();
  return (
    <Link
      className={`ui-btn ui-btn-primary lp-launch${large ? " lp-launch-lg" : ""}`}
      href={APP_HOME}
      onClick={() => trackCta(location)}
    >
      {t("Launch app")}
      <span aria-hidden="true">→</span>
    </Link>
  );
}

/** Section kicker: a hairline rule, a mono index and the section label. */
function Kicker({ index, children }: { index: string; children: ReactNode }) {
  return (
    <div className="lp-kicker">
      <span className="lp-index ui-num" aria-hidden="true">
        {index}
      </span>
      <p className="ui-eyebrow">{children}</p>
    </div>
  );
}

/** Illustrative market deck: a front market with a YES price and its order
 * pair, and two markets behind it. Every figure is an example, as the caption
 * under the deck says. */
function HeroDeck() {
  const { t } = useI18n();
  return (
    <div className="lp-deck-wrap">
      <div
        className="lp-deck"
        role="img"
        aria-label={t(
          "Illustration: a YES order and a NO order meet at one dollar",
        )}
      >
        <div
          className="lp-deck-card lp-deck-card-back"
          aria-hidden="true"
          style={{ "--i": 0, "--rot": "-2deg" } as CSSProperties}
        >
          <div className="lp-deck-meta">
            <span className="ui-badge">{t("Multi-outcome")}</span>
          </div>
        </div>
        <div
          className="lp-deck-card lp-deck-card-back lp-deck-card-b"
          aria-hidden="true"
          style={{ "--i": 1, "--rot": "1.5deg" } as CSSProperties}
        />
        <div
          className="lp-deck-card lp-deck-card-front"
          aria-hidden="true"
          style={{ "--i": 2, "--rot": "0deg" } as CSSProperties}
        >
          <div className="lp-deck-meta">
            <span className="ui-badge">{t("Binary")}</span>
            <span className="lp-deck-status">{t("Open")}</span>
            <span className="lp-deck-closes ui-num">
              {t("Closes in {value0}", { value0: "2d 4h" })}
            </span>
          </div>
          <p className="lp-deck-question">
            {t("Will the same rocket booster launch twice in 24 hours?")}
          </p>
          <div className="lp-deck-odds">
            <div className="lp-deck-pct-wrap">
              <span className="lp-deck-pct-label">YES</span>
              <span className="lp-deck-pct ui-num">62%</span>
            </div>
            <svg
              className="lp-deck-spark"
              viewBox="0 0 240 64"
              preserveAspectRatio="none"
              focusable="false"
            >
              <path
                className="lp-deck-spark-area"
                d="M0 50L20 46L40 52L60 44L80 46L100 38L120 42L140 34L160 37L180 29L200 33L220 24L240 22V64H0Z"
              />
              <path
                className="lp-deck-spark-line"
                d="M0 50L20 46L40 52L60 44L80 46L100 38L120 42L140 34L160 37L180 29L200 33L220 24L240 22"
              />
            </svg>
          </div>
          <div className="lp-deck-split">
            <span
              className="lp-deck-split-yes"
              style={{ "--w": "62%" } as CSSProperties}
            />
            <span
              className="lp-deck-split-no"
              style={{ "--w": "38%" } as CSSProperties}
            />
          </div>
          <div className="lp-deck-outcomes">
            <span className="lp-deck-outcome lp-deck-outcome-yes ui-num">
              YES 62¢
            </span>
            <span className="lp-deck-outcome lp-deck-outcome-no ui-num">
              NO 38¢
            </span>
          </div>
          <p className="lp-deck-sum ui-num">
            <span>62¢ + 38¢ =</span>
            <strong>$1.00</strong>
          </p>
        </div>
      </div>
      <p className="lp-deck-caption">
        {t("Example prices, not live quotes or guaranteed probabilities.")}
      </p>
    </div>
  );
}

function BookArt() {
  return (
    <div className="lp-art-book" aria-hidden="true">
      {[72, 54, 88, 40, 64].map((w, i) => (
        <span
          key={`b${i}`}
          className="yes"
          style={{ "--w": `${w}%`, "--i": i } as CSSProperties}
        />
      ))}
      <i />
      {[48, 80, 36, 66, 58].map((w, i) => (
        <span
          key={`s${i}`}
          className="no"
          style={{ "--w": `${w}%`, "--i": i } as CSSProperties}
        />
      ))}
    </div>
  );
}

function ChainsArt() {
  return (
    <div className="lp-art-chains" aria-hidden="true">
      <span>Solana</span>
      <i />
      <span>Canton</span>
    </div>
  );
}

function ResolveArt() {
  return (
    <div className="lp-art-resolve" aria-hidden="true">
      <span />
      <span />
      <span />
      <b>✓</b>
    </div>
  );
}

function ClubsArt() {
  return (
    <div className="lp-art-clubs" aria-hidden="true">
      {Array.from({ length: 7 }, (_, i) => (
        <span key={i} style={{ "--i": i } as CSSProperties} />
      ))}
    </div>
  );
}

function OutcomesArt() {
  return (
    <div className="lp-art-outcomes" aria-hidden="true">
      {[62, 24, 14].map((w, i) => (
        <span key={i} style={{ "--w": `${w}%`, "--i": i } as CSSProperties} />
      ))}
    </div>
  );
}

function StandardArt() {
  return (
    <div className="lp-art-standard" aria-hidden="true">
      <code>{"interface MarketFactory"}</code>
      <code>{"  create : Terms -> Market"}</code>
      <code>{"  policy : Eligibility"}</code>
    </div>
  );
}

function SettleArt() {
  return (
    <div className="lp-art-settle" aria-hidden="true">
      <span className="yes">YES</span>
      <i />
      <span className="no">NO</span>
    </div>
  );
}

function FeeArt() {
  const { t } = useI18n();
  return (
    <div className="lp-fee" aria-hidden="true">
      <div className="lp-fee-bar">
        <span className="lp-fee-platform" />
        <span className="lp-fee-club" />
      </div>
      <div className="lp-fee-legend">
        <span>{t("Platform")}</span>
        <span>{t("Club operator")}</span>
      </div>
    </div>
  );
}

export function Landing() {
  const { t } = useI18n(),
    root = useReveal<HTMLDivElement>(),
    [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 12);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  const features: Feature[] = [
    {
      title: t("A real order book"),
      body: t(
        "Limit orders on YES and NO. Prices are set by traders, not a house.",
      ),
      art: <BookArt />,
      wide: true,
    },
    ...(CANTON_ENABLED
      ? [
          {
            title: t("Two chains, one app"),
            body: t(
              "Public speed on Solana. Private, institutional markets on Canton.",
            ),
            art: <ChainsArt />,
          },
        ]
      : []),
    {
      title: t("Rules you can read"),
      body: t(
        "Published criteria, evidence and a review window before payout.",
      ),
      art: <ResolveArt />,
    },
    {
      title: t("Clubs"),
      body: t("Private communities with their own markets and members."),
      art: <ClubsArt />,
    },
    {
      title: t("Many outcomes"),
      body: t("Not just yes or no. Trade every candidate in one market."),
      art: <OutcomesArt />,
    },
    {
      title: t("Settles atomically"),
      body: t("Trades, fees and payouts settle together or not at all."),
      art: <SettleArt />,
    },
    ...(CANTON_ENABLED
      ? [
          {
            title: t("An open standard"),
            body: t(
              "Canton markets are created through an open-source factory anyone can run.",
            ),
            art: <StandardArt />,
            wide: true,
          },
        ]
      : []),
  ];

  const steps = [
    [t("Pick a question"), t("Anything with a clear, checkable answer.")],
    [t("Buy YES or NO"), t("The price is the market's probability.")],
    [t("Collect $1"), t("Each winning contract pays one dollar.")],
  ];

  return (
    <div className="lp ui-standalone" ref={root}>
      <a className="lp-skip" href="#lp-main">
        {t("Skip to content")}
      </a>
      <header className={`lp-nav${scrolled ? " is-scrolled" : ""}`}>
        <div className="lp-nav-inner">
          <Link className="lp-brand" href="/" aria-label={t("Outcomia home")}>
            <BrandMark />
            <span>Outcomia</span>
          </Link>
          <nav className="lp-links" aria-label={t("Sections")}>
            <a href="#features">{t("Features")}</a>
            <a href="#how">{t("How it works")}</a>
            <a href="#creator-clubs">{t("Creator Clubs")}</a>
            <a href="#gameday">{t("GameDay")}</a>
          </nav>
          <div className="lp-nav-actions">
            <DisplayPreferences />
            <LaunchButton location="landing_nav" />
          </div>
        </div>
      </header>

      <main id="lp-main">
        <section className="lp-hero" aria-labelledby="lp-title">
          <div className="lp-hero-inner">
            <div className="lp-hero-copy">
              <p
                className="ui-eyebrow lp-in"
                style={{ "--d": 0 } as CSSProperties}
              >
                {CANTON_ENABLED
                  ? t("Prediction markets on Solana and Canton")
                  : t("Prediction markets on Solana")}
              </p>
              <h1 id="lp-title" className="lp-display">
                <span
                  className="lp-line lp-in"
                  style={{ "--d": 1 } as CSSProperties}
                >
                  {t("Every outcome")}
                </span>{" "}
                <span
                  className="lp-line lp-line-em lp-in"
                  style={{ "--d": 2 } as CSSProperties}
                >
                  <em>{t("has a market.")}</em>
                </span>
              </h1>
              <p className="lp-sub lp-in" style={{ "--d": 3 } as CSSProperties}>
                {t("Trade what you believe. Get paid when you're right.")}
              </p>
              <div
                className="lp-cta lp-in"
                style={{ "--d": 4 } as CSSProperties}
              >
                <LaunchButton location="landing_hero" large />
                <a
                  className="ui-btn ui-btn-ghost lp-ghost lp-launch-lg"
                  href="#features"
                >
                  {t("Explore features")}
                </a>
              </div>
              <p className="lp-note lp-in" style={{ "--d": 5 } as CSSProperties}>
                {t("Solana devnet preview. Markets use test tokens.")}
              </p>
            </div>
            <HeroDeck />
          </div>
        </section>

        <div className="lp-marquee" role="group" aria-label={t("Market topics")}>
          <div className="lp-marquee-track">
            {/* Six identical copies: the track moves by half its width, so
                three copies always cover the viewport, even at 2560px. */}
            {[0, 1, 2, 3, 4, 5].map((copy) => (
              <ul key={copy} aria-hidden={copy > 0 || undefined}>
                {topics.map((topic) => (
                  <li key={topic}>{t(topic)}</li>
                ))}
              </ul>
            ))}
          </div>
        </div>

        <section
          id="features"
          className="lp-section lp-features-layout"
          aria-labelledby="features-title"
        >
          <div className="lp-section-head" data-reveal>
            <Kicker index="01">{t("Features")}</Kicker>
            <h2 id="features-title" className="lp-h2">
              {t("Everything a market needs.")}
            </h2>
            <p className="lp-features-lede">
              {t(
                "Trading, rules and settlement, with no house in the middle.",
              )}
            </p>
            <div className="lp-features-actions">
              <LaunchButton location="landing_features" />
            </div>
          </div>
          <ul className="lp-feature-list">
            {features.map((f, i) => (
              <li
                key={f.title}
                className={`lp-feature${f.wide ? " lp-feature-wide" : ""}`}
                data-reveal
                style={{ "--reveal-index": i } as CSSProperties}
              >
                <span className="lp-feature-n ui-num" aria-hidden="true">
                  {String(i + 1).padStart(2, "0")}
                </span>
                <div className="lp-feature-copy">
                  <h3>
                    {f.title}
                    {f.soon ? (
                      <span className="ui-badge ui-badge-accent lp-soon">
                        {t("Coming soon")}
                      </span>
                    ) : null}
                  </h3>
                  <p>{f.body}</p>
                </div>
                <div className="lp-feature-art">{f.art}</div>
              </li>
            ))}
          </ul>
        </section>

        <section id="how" className="lp-band" aria-labelledby="how-title">
          <div className="lp-band-inner">
            <div className="lp-section-head" data-reveal>
              <Kicker index="02">{t("How it works")}</Kicker>
              <h2 id="how-title" className="lp-h2">
                {t("Three steps. No house.")}
              </h2>
            </div>
            <ol className="lp-steps">
              {steps.map(([title, body], i) => (
                <li
                  key={title}
                  data-reveal
                  style={{ "--reveal-index": i } as CSSProperties}
                >
                  <span className="lp-step-n ui-num">0{i + 1}</span>
                  <h3>{title}</h3>
                  <p>{body}</p>
                </li>
              ))}
            </ol>
          </div>
        </section>

        <section
          id="creator-clubs"
          className="lp-section lp-split"
          aria-labelledby="creator-title"
        >
          <div className="lp-split-copy" data-reveal>
            <Kicker index="03">
              {t("Creator Clubs")}{" "}
              <span className="ui-badge ui-badge-accent">
                {t("Coming soon")}
              </span>
            </Kicker>
            <h2 id="creator-title" className="lp-h2">
              {t("Build a community. Earn from its markets.")}
            </h2>
            <ul className="lp-checks">
              <li>{t("Public, open or private clubs")}</li>
              <li>{t("Verified, staked operators")}</li>
              <li>{t("Fee sharing enforced on-chain")}</li>
              <li>{t("Independent resolution, never the operator")}</li>
            </ul>
          </div>
          <div
            className="lp-split-art"
            data-reveal
            style={{ "--reveal-index": 1 } as CSSProperties}
          >
            <FeeArt />
          </div>
        </section>

        <section
          id="gameday"
          className="lp-section lp-split"
          aria-labelledby="gameday-title"
        >
          <div className="lp-split-art" data-reveal>
            <StadiumArt />
          </div>
          <div
            className="lp-split-copy"
            data-reveal
            style={{ "--reveal-index": 1 } as CSSProperties}
          >
            <Kicker index="04">
              {t("GameDay")}{" "}
              <span className="ui-badge ui-badge-accent">
                {t("Coming soon")}
              </span>
            </Kicker>
            <h2 id="gameday-title" className="lp-h2">
              {t("Match day, on the order book.")}
            </h2>
            <ul className="lp-checks">
              <li>{t("Markets lock before the action")}</li>
              <li>{t("Home, draw and away in one book")}</li>
              <li>{t("Football first. More sports later.")}</li>
            </ul>
            <div className="ui-actions gd-actions">
              <Link className="ui-btn" href="/gameday/live">
                {t("See GameDay")}
              </Link>
            </div>
          </div>
        </section>

        <section className="lp-final" aria-labelledby="final-title">
          <div className="lp-final-inner" data-reveal>
            <h2 id="final-title" className="lp-h2 lp-final-title">
              {t("Your view. Your market.")}
            </h2>
            <div className="lp-final-side">
              <p className="lp-final-sub">
                {t("Trade what you believe. Get paid when you're right.")}
              </p>
              <LaunchButton location="landing_final" large />
            </div>
          </div>
        </section>
      </main>
    </div>
  );
}
