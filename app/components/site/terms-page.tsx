"use client";
/** Terms and conditions for the devnet preview. The legal text is English
 * only; the page frame is translated. */
import Link from "next/link";
import { useI18n } from "../preferences-provider";
import { PageShell } from "./page-shell";
import { CONTACT_EMAIL } from "./site-footer";

const UPDATED = "2 December 2026";

const SECTIONS: { title: string; body: string[] }[] = [
  {
    title: "About these terms",
    body: [
      "These terms apply to your use of outcomia.xyz and the Outcomia apps (the “Service”). By connecting a wallet or using the Service, you agree to them. If you do not agree, do not use the Service.",
    ],
  },
  {
    title: "A devnet preview",
    body: [
      "Outcomia currently runs on Solana devnet. Markets use test tokens that have no monetary value and cannot be exchanged for money. Balances, markets and history may be reset, and features may change or be removed without notice.",
      "These terms cover the preview. They will be updated before any launch with real assets.",
    ],
  },
  {
    title: "Who can use Outcomia",
    body: [
      "You must be at least 18 years old and able to agree to these terms. You may not use the Service where prediction markets, event contracts or similar products are prohibited, or if you are subject to sanctions. You are responsible for following the laws that apply to you.",
    ],
  },
  {
    title: "Your wallet",
    body: [
      "Outcomia is non-custodial. We never hold your private keys or seed phrase and cannot recover them. Every transaction is signed by you, and confirmed blockchain transactions cannot be reversed. Keep your wallet secure; we will never ask for your keys.",
    ],
  },
  {
    title: "Markets and results",
    body: [
      "Each market publishes its rules, the source used to decide it and its close time. Results are proposed after the event, can be checked during a review window and can be disputed before payout. A market with an error may be corrected, cancelled or resolved as invalid under its published rules.",
      "Market creators and club admins may set their own rules within the limits of the Service. We may remove markets, clubs or content that break these terms.",
    ],
  },
  {
    title: "Fees",
    body: [
      "Any trading fee is shown before you sign. Solana network fees and account rent are paid to the network, not to Outcomia.",
    ],
  },
  {
    title: "Acceptable use",
    body: [
      "Do not manipulate markets, trade with yourself to fake activity, exploit bugs, interfere with the Service or other users, impersonate others, or use the Service for anything illegal. If you find a bug or security issue, report it to us instead of using it.",
    ],
  },
  {
    title: "Your content",
    body: [
      "You keep ownership of what you post, such as profile names, club details and callouts. You allow us to display it as part of the Service. We may hide or remove content that is unlawful, misleading or abusive.",
    ],
  },
  {
    title: "No advice",
    body: [
      "Information on Outcomia, including prices and market descriptions, is not financial, investment, legal or tax advice.",
    ],
  },
  {
    title: "Risks",
    body: [
      "Blockchain software can fail. Smart contract bugs, network outages, delayed data and wallet problems can cause losses or prevent trading. The Service is provided “as is” and “as available”, without warranties of any kind.",
    ],
  },
  {
    title: "Limitation of liability",
    body: [
      "To the extent the law allows, Outcomia and its contributors are not liable for indirect or consequential losses, lost profits or lost data arising from your use of the Service.",
    ],
  },
  {
    title: "Changes",
    body: [
      "We may update these terms. The date at the top shows the latest version. If you keep using the Service after a change, you accept the updated terms.",
    ],
  },
];

export function TermsPage() {
  const { t } = useI18n();
  return (
    <PageShell>
      <article className="site-doc site-terms legal-doc">
        <header className="site-head legal-head">
          <p className="ui-eyebrow">{t("Legal")}</p>
          <h1 className="ui-h1 legal-title">{t("Terms and conditions")}</h1>
          <p className="site-note">
            {t("Last updated {value0}", { value0: UPDATED })}
            {" · "}
            {t("The English text is the official version.")}
          </p>
        </header>
        <nav className="site-toc legal-toc" aria-label={t("On this page")}>
          <ol>
            {SECTIONS.map((s, i) => (
              <li key={s.title}>
                <a href={`#terms-${i + 1}`}>{s.title}</a>
              </li>
            ))}
            <li>
              <a href={`#terms-${SECTIONS.length + 1}`}>{t("Contact")}</a>
            </li>
          </ol>
        </nav>
        {SECTIONS.map((s, i) => (
          <section
            key={s.title}
            id={`terms-${i + 1}`}
            className="legal-section"
          >
            <h2 className="ui-h3 legal-heading">
              <span className="legal-num">{i + 1}.</span> {s.title}
            </h2>
            {s.body.map((p) => (
              <p key={p.slice(0, 24)}>{p}</p>
            ))}
          </section>
        ))}
        <section
          id={`terms-${SECTIONS.length + 1}`}
          className="legal-section"
        >
          <h2 className="ui-h3 legal-heading">
            <span className="legal-num">{SECTIONS.length + 1}.</span>{" "}
            {t("Contact")}
          </h2>
          <p>
            {t("Questions about these terms?")}{" "}
            <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>
            {" · "}
            <Link href="/contact">{t("Contact page")}</Link>
          </p>
        </section>
      </article>
    </PageShell>
  );
}
