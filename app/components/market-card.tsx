"use client";
import type { ReactNode } from "react";
import Link from "next/link";
import { closeCountdown } from "../lib/market-countdown";
import { useI18n } from "./preferences-provider";
import "./market-card.css";

export type MarketCardFact = { label: string; value: ReactNode };

export type MarketCardProps = {
  kind: "binary" | "multi";
  /** The market page. The question is the card's only link. */
  href: string;
  title: string;
  /** On-chain status in lowercase, or "expired" once trading has ended unresolved. */
  status: string;
  /** Status text, already translated. */
  statusText: string;
  /** Trading close, in Unix seconds. */
  closeTs: number;
  /** Unix seconds for the countdown. Omit to show no countdown. */
  now?: number;
  result: ReactNode;
  /** Optional line under the result, e.g. a price market's live price. */
  live?: ReactNode;
  facts: readonly MarketCardFact[];
  chips?: ReactNode;
  /** Explorer link for the market account. */
  account?: { href: string; address: string };
};

/** Statuses after which a market takes no further trades. */
const OVER = new Set(["expired", "frozen", "proposed", "resolved"]);

/** One chassis for binary and multi-outcome market cards: a meta row, the
 * question as the card's link, hairline facts, then a footer. */
export function MarketCard({
  kind,
  href,
  title,
  status,
  statusText,
  closeTs,
  now,
  result,
  live,
  facts,
  chips,
  account,
}: MarketCardProps) {
  const { t, locale } = useI18n();
  const countdown =
    now === undefined ? null : closeCountdown(closeTs, now, locale);
  const countdownText =
    countdown === null
      ? null
      : OVER.has(status) || countdown.closed
        ? t("Closed")
        : t("Closes in {value0}", { value0: countdown.text });
  return (
    <article className="prediction-card" data-kind={kind}>
      <div className="market-card-meta">
        <span className={`ui-badge market-kind-${kind}`}>
          {t(kind === "multi" ? "Multi-outcome" : "Binary")}
        </span>
        <span className="ui-badge market-status-badge" data-status={status}>
          {statusText}
        </span>
        {countdownText !== null && (
          <span className="market-card-countdown" aria-live="off">
            {countdownText}
          </span>
        )}
      </div>
      <h3 className="market-card-title">
        <Link className="market-card-link" href={href}>
          {title}
        </Link>
      </h3>
      {result}
      {live}
      <dl className="market-card-facts">
        {facts.map((fact) => (
          <div key={fact.label}>
            <dt>{fact.label}</dt>
            <dd>{fact.value}</dd>
          </div>
        ))}
      </dl>
      {chips}
      <div className="market-card-foot">
        {account && (
          <a
            className="market-explorer-link market-card-explorer"
            href={account.href}
            target="_blank"
            rel="noreferrer"
            title={account.address}
            aria-label={t("View {value0} in the explorer", { value0: title })}
          >
            <span aria-hidden="true">↗</span>
          </a>
        )}
        <span className="market-card-trade" aria-hidden="true">
          {t(
            status === "resolved"
              ? "View result"
              : OVER.has(status)
                ? "View market"
                : "Trade",
          )}{" "}
          <span className="market-card-arrow">→</span>
        </span>
      </div>
    </article>
  );
}
