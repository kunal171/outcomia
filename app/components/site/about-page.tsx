"use client";

import Link from "next/link";
import { useI18n } from "../preferences-provider";
import { PageShell } from "./page-shell";

export function AboutPage() {
  const { t } = useI18n();

  return (
    <PageShell standalone>
      <article className="site-doc site-about">
        <header className="site-head">
          <h1>{t("About Outcomia")}</h1>
          <p className="ui-lead">
            {t(
              "Outcomia is a prediction market platform where people can trade on the outcomes of real-world events.",
            )}
          </p>
        </header>
        <div className="site-about-grid">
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
        <section
          className="site-about-approach"
          aria-labelledby="about-approach"
        >
          <h2 id="about-approach" className="ui-h2">
            {t("How we build")}
          </h2>
          <p>
            {t(
              "We publish market rules before trading starts. On Solana, orders, trades, and settlement are recorded on-chain. A review window gives people time to check a proposed result before payouts.",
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
