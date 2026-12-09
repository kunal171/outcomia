"use client";

import Link from "next/link";
import { useI18n } from "../preferences-provider";
import { useReveal } from "../ui/use-reveal";
import { PageShell } from "./page-shell";

export function AboutPage() {
  const { t } = useI18n();
  const article = useReveal<HTMLElement>();

  return (
    <PageShell standalone>
      <article ref={article} className="site-doc site-about">
        <div className="site-about-opening">
          <header className="site-head site-about-hero">
            <p className="ui-eyebrow">{t("About Outcomia")}</p>
            <h1>{t("What happens next?")}</h1>
            <p className="ui-lead">
              {t(
                "A prediction market puts a price on a possible outcome. As people trade, that price shows how expectations are changing.",
              )}
            </p>
          </header>
          <figure className="site-about-example" data-reveal="">
            <figcaption>{t("Illustrative market")}</figcaption>
            <p className="site-about-question">
              {t("Will the home team win?")}
            </p>
            <ol className="site-about-prices">
              <li>
                <span>{t("Before team news")}</span>
                <strong>{t("YES")} 45¢</strong>
                <span className="site-about-bar" aria-hidden="true" />
              </li>
              <li>
                <span>{t("After team news")}</span>
                <strong>{t("YES")} 60¢</strong>
                <span className="site-about-bar" aria-hidden="true" />
              </li>
            </ol>
          </figure>
        </div>

        <div className="site-about-narrative">
          <section className="site-about-story" aria-labelledby="about-story">
            <h2 id="about-story" className="ui-h2" data-reveal="">
              {t("Why we started")}
            </h2>
            <div data-reveal="">
              <p>
                {t(
                  "Imagine a football match. The lineups come out and the home team’s top scorer is starting. Some fans change their minds about who will win. As traders place orders at new prices, you can see that change in the market.",
                )}
              </p>
              <p>
                {t(
                  "We built Outcomia around that idea, starting with an on-chain order book on Solana. That gave us a way to match trades and leave a record of how a market played out.",
                )}
              </p>
            </div>
          </section>
          <div className="site-about-grid">
            <section aria-labelledby="about-mission" data-reveal="">
              <h2 id="about-mission" className="ui-h2">
                {t("Our mission")}
              </h2>
              <p>
                {t(
                  "We’re building prediction markets that are easy to understand and verify. Every market should make it clear what you’re trading on, when trading closes, and what evidence decides the outcome.",
                )}
              </p>
            </section>
            <section aria-labelledby="about-vision" data-reveal="">
              <h2 id="about-vision" className="ui-h2">
                {t("Our vision")}
              </h2>
              <p>
                {t(
                  "We want communities to create markets around the questions they care about and use market prices to see how expectations change as new information comes in.",
                )}
              </p>
            </section>
          </div>
          <section
            className="site-about-build"
            aria-labelledby="about-building"
          >
            <h2 id="about-building" className="ui-h2" data-reveal="">
              {t("What we’re building")}
            </h2>
            <dl>
              <div data-reveal="">
                <dt>{t("Markets for real events")}</dt>
                <dd>
                  {t(
                    "Trade yes-or-no questions and markets with several possible outcomes. On Solana, one collateral balance can fund trades across several markets.",
                  )}
                </dd>
              </div>
              <div data-reveal="">
                <dt>{t("Clubs and GameDay")}</dt>
                <dd>
                  {t(
                    "Clubs give communities a place to run public or members-only markets. GameDay brings predictions to football matches and lets fans pick fantasy teams or challenge friends.",
                  )}
                </dd>
              </div>
              <div data-reveal="">
                <dt>{t("Results you can verify")}</dt>
                <dd>
                  {t(
                    "Market rules name the evidence that decides the outcome before trading begins. Once a result is proposed, there’s time to check it before payouts. Settlement is recorded on-chain.",
                  )}
                </dd>
              </div>
            </dl>
          </section>
          <section className="site-about-story" aria-labelledby="about-today">
            <h2 id="about-today" className="ui-h2" data-reveal="">
              {t("Where we are today")}
            </h2>
            <p data-reveal="">
              {t(
                "Outcomia is available on Solana devnet with test tokens. In parallel, we’re developing a Canton implementation for markets that need privacy between participants.",
              )}
            </p>
          </section>
          <div className="ui-actions">
            <Link href="/guide" className="ui-btn ui-btn-primary">
              {t("Read the guide")}
            </Link>
            <Link href="/contact" className="ui-btn">
              {t("Contact us")}
            </Link>
          </div>
        </div>
      </article>
    </PageShell>
  );
}
