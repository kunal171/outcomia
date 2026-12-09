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
        <header className="site-head site-about-hero">
          <h1>{t("About Outcomia")}</h1>
          <p className="ui-lead">
            {t(
              "Outcomia is a prediction market platform where people can trade on the outcomes of real-world events.",
            )}
          </p>
        </header>
        <section
          className="site-about-story"
          aria-labelledby="about-story"
          data-reveal=""
        >
          <h2 id="about-story" className="ui-h2">
            {t("Why we started")}
          </h2>
          <p>
            {t(
              "A match, a price target, or a public decision can draw plenty of opinions. We wanted a way to see what people expect to happen and how those expectations change when new information arrives.",
            )}
          </p>
          <p>
            {t(
              "That idea led us to build an on-chain order book on Solana. It gave us a foundation for markets with defined outcomes, prices that move as people trade, and a record anyone can check.",
            )}
          </p>
        </section>
        <div className="site-about-grid" data-reveal="">
          <section aria-labelledby="about-mission">
            <h2 id="about-mission" className="ui-h2">
              {t("Our mission")}
            </h2>
            <p>
              {t(
                "We’re building prediction markets that are easy to understand and verify. Every market should make it clear what you’re trading on, when trading closes, and what evidence decides the outcome.",
              )}
            </p>
          </section>
          <section aria-labelledby="about-vision">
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
        <section className="site-about-build" aria-labelledby="about-building">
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
                  "Market rules and resolution sources are published before trading starts. On Solana, orders, trades, and settlement are recorded on-chain. A review window gives people time to check a proposed result before payouts.",
                )}
              </dd>
            </div>
          </dl>
        </section>
        <section
          className="site-about-story"
          aria-labelledby="about-today"
          data-reveal=""
        >
          <h2 id="about-today" className="ui-h2">
            {t("Where we are today")}
          </h2>
          <p>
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
      </article>
    </PageShell>
  );
}
