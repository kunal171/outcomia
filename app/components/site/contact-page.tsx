"use client";
/** Contact form. There is no mail server: sending opens the visitor's email
 * app with the message addressed to us, so nothing is stored on our side. */
import { useState, type FormEvent } from "react";
import { useI18n } from "../preferences-provider";
import { PageShell } from "./page-shell";
import { CONTACT_EMAIL } from "./site-footer";

const TOPICS = [
  "General question",
  "Help with trading",
  "Partnerships",
  "Report a bug",
  "Security issue",
] as const;
/** Mail apps cut long mailto links, so the message has a limit. */
const MAX_MESSAGE = 1500;

export function ContactPage() {
  const { t } = useI18n();
  const [name, setName] = useState(""),
    [email, setEmail] = useState(""),
    [topic, setTopic] = useState<(typeof TOPICS)[number]>(TOPICS[0]),
    [message, setMessage] = useState(""),
    [sent, setSent] = useState(false),
    [copied, setCopied] = useState(false);

  function send(event: FormEvent) {
    event.preventDefault();
    const subject = `[Outcomia] ${topic}${name ? ` from ${name}` : ""}`;
    const details = [name && `Name: ${name}`, email && `Reply to: ${email}`];
    const body = `${message.trim()}\n\n—\n${details.filter(Boolean).join("\n")}`;
    window.location.href = `mailto:${CONTACT_EMAIL}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
    setSent(true);
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(CONTACT_EMAIL);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      /* The address stays visible to copy by hand. */
    }
  }

  return (
    <PageShell>
      <div className="site-doc legal-doc legal-contact">
        <header className="site-head legal-head">
          <p className="ui-eyebrow">{t("Contact us")}</p>
          <h1 className="ui-h1 legal-title">{t("Talk to the Outcomia team")}</h1>
          <p className="ui-lead">
            {t(
              "Questions, feedback, partnerships or a bug to report: write to us and we will reply by email.",
            )}
          </p>
        </header>
        <div className="site-contact">
          <form className="ui-card site-form legal-form" onSubmit={send}>
            <label>
              {t("Your name")}
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                autoComplete="name"
                maxLength={80}
              />
            </label>
            <label>
              {t("Your email")}
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                autoComplete="email"
                required
                maxLength={120}
              />
            </label>
            <label>
              {t("Topic")}
              <select
                value={topic}
                onChange={(e) =>
                  setTopic(e.target.value as (typeof TOPICS)[number])
                }
              >
                {TOPICS.map((value) => (
                  <option key={value} value={value}>
                    {t(value)}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {t("Message")}
              <textarea
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                rows={7}
                required
                maxLength={MAX_MESSAGE}
              />
              <small className="site-count">
                {message.length} / {MAX_MESSAGE}
              </small>
            </label>
            {topic === "Security issue" && (
              <p className="site-note">
                {t(
                  "Please don't share private keys or seed phrases. We will never ask for them.",
                )}
              </p>
            )}
            <button type="submit" className="ui-btn ui-btn-primary">
              {t("Open in my email app")}
            </button>
            <p className="site-note">
              {t(
                "Sending opens your email app with the message filled in. Nothing is stored on this site.",
              )}
            </p>
            {sent && (
              <p role="status" className="site-sent">
                {t(
                  "If your email app did not open, write to {value0} directly.",
                  { value0: CONTACT_EMAIL },
                )}
              </p>
            )}
          </form>
          <aside className="ui-card site-aside legal-aside">
            <h2 className="ui-h3">{t("Email us directly")}</h2>
            <a className="site-email" href={`mailto:${CONTACT_EMAIL}`}>
              {CONTACT_EMAIL}
            </a>
            <button
              type="button"
              className="ui-btn"
              onClick={() => void copy()}
            >
              {copied ? t("Copied") : t("Copy address")}
            </button>
            <p className="site-note">
              {t("We usually reply within two working days.")}
            </p>
          </aside>
        </div>
      </div>
    </PageShell>
  );
}
