"use client";
import Link from "next/link";
import { useId, useRef, type ReactNode } from "react";
import { useI18n } from "../preferences-provider";
import type { EvidenceCheck } from "../../lib/evidence-check";
import {
  describeEvidence,
  liveSlug,
  shortId,
  type EvidenceView,
  type Link as EvidenceLink,
  type Row,
} from "../../lib/evidence-view";
import { formatUsd } from "../../lib/coingecko/decimal";

/** A proposal's evidence, laid out for people: the score and goals behind a
 * GameDay result, a price against its strike, or a written result with its
 * sources. Only verified JSON is shown; other files are only linked. */
export function EvidenceDialog({
  uri,
  url,
  fingerprint,
  result,
}: {
  uri: string;
  url: string;
  fingerprint: string;
  result: EvidenceCheck | null;
}) {
  const { t, locale } = useI18n();
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const view =
    result?.state === "verified" ? describeEvidence(result.json) : null;

  const when = (value: string | number | null) => {
    if (value === null) return null;
    const dateOnly =
      typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);
    const date = new Date(typeof value === "number" ? value * 1000 : value);
    if (Number.isNaN(date.getTime()))
      return typeof value === "string" ? value : null;
    return dateOnly
      ? date.toLocaleDateString(locale, {
          timeZone: "UTC",
          dateStyle: "medium",
        })
      : `${date.toLocaleString(locale, {
          timeZone: "UTC",
          dateStyle: "medium",
          timeStyle: "short",
        })} UTC`;
  };
  const outcome = (value: string | null) => {
    if (!value) return null;
    const key = value.toLowerCase();
    const [cls, label] =
      key === "yes"
        ? ["ui-badge-yes", "YES"]
        : key === "no"
          ? ["ui-badge-no", "NO"]
          : key === "invalid"
            ? ["ui-badge-warn", t("Invalid")]
            : ["", value];
    return <span className={`ui-badge ${cls}`}>{label}</span>;
  };
  const link = (l: EvidenceLink) => (
    <a href={l.href} target="_blank" rel="noopener noreferrer">
      {l.label} ↗
    </a>
  );
  /** Label and value rows; empty values are left out. */
  const rows = (items: [string, ReactNode][]) => (
    <dl className="ui-dl">
      {items.map(([label, value], i) =>
        value === null || value === undefined || value === false ? null : (
          <div key={i} className="rules-dialog-row">
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ),
      )}
    </dl>
  );
  const anyRows = (items: Row[]): ReactNode =>
    rows(
      items.map((r) => [
        r.label,
        typeof r.value === "string" ? (
          r.value
        ) : Array.isArray(r.value) ? (
          <div className="evidence-group">{anyRows(r.value)}</div>
        ) : (
          link(r.value)
        ),
      ]),
    );

  /** What a GameDay live market is on, from its slug and the team names. */
  const marketLabel = (slug: string, home: string, away: string) => {
    const s = liveSlug(slug);
    if (!s) return slug;
    if (s.type === "total") return t("{n} or more goals", { n: s.n });
    const team = s.side === "home" ? home : away;
    return s.type === "first"
      ? t("{team} score first", { team })
      : s.type === "next"
        ? t("{team} score next at {score}", { team, score: s.score })
        : t("{team} score goal {n}", { team, n: s.n });
  };

  function liveBody(view: Extract<EvidenceView, { kind: "live" }>) {
    const team = (side: "home" | "away" | null) =>
      side === "home" ? view.home : side === "away" ? view.away : "";
    const label = (slug: string) => marketLabel(slug, view.home, view.away);
    const finished = !!view.status && /full|finished/i.test(view.status);
    return (
      <>
        <div className="evidence-score">
          <span>{view.home}</span>
          <strong>
            {view.score.home}
            <i>–</i>
            {view.score.away}
          </strong>
          <span>{view.away}</span>
        </div>
        <p className="evidence-meta">
          {[
            view.league,
            view.status,
            !finished && view.minute !== null ? `${view.minute}'` : null,
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>
        <section>
          <h3>{t("Goals")}</h3>
          {view.goals.length ? (
            <ol className="evidence-list">
              {view.goals.map((g, i) => (
                <li key={i}>
                  <span className="evidence-minute">{g.minute}</span>
                  <span>{team(g.side) || t("Goal")}</span>
                  {g.detail && (
                    <span className="evidence-note">{g.detail}</span>
                  )}
                </li>
              ))}
            </ol>
          ) : (
            <p className="evidence-meta">{t("No goals")}</p>
          )}
        </section>
        <section>
          <h3>{t("Markets decided")}</h3>
          <ul className="evidence-list">
            {view.decisions.map((d, i) => (
              <li key={i}>
                {d.market ? (
                  <Link href={`/predictions/${d.market}`}>{label(d.slug)}</Link>
                ) : (
                  <span>{label(d.slug)}</span>
                )}
                {d.correction && (
                  <span className="ui-badge">{t("Correction")}</span>
                )}
                {outcome(d.outcome)}
              </li>
            ))}
          </ul>
        </section>
        {rows([
          [t("Kick-off"), when(view.kickoff)],
          [t("Observed"), when(view.observedAt)],
          [t("Source"), view.source && link(view.source)],
        ])}
      </>
    );
  }

  function body(view: EvidenceView): ReactNode {
    if (view.kind === "live") return liveBody(view);
    if (view.kind === "withdrawn")
      return (
        <>
          <p className="rules-dialog-lead">{view.note}</p>
          <ul className="evidence-list">
            {view.markets.map((m, i) => (
              <li key={i}>
                <Link href={`/predictions/${m.market}`}>
                  {m.slug
                    ? marketLabel(m.slug, t("Home team"), t("Away team"))
                    : shortId(m.market)}
                </Link>
                {outcome("invalid")}
              </li>
            ))}
          </ul>
          {rows([[t("Observed"), when(view.observedAt)]])}
        </>
      );
    if (view.kind === "price")
      return (
        <>
          <div className="evidence-price">
            <div>
              <span>{t("Settlement price")}</span>
              <strong>
                {view.price ? formatUsd(view.price, locale) : "—"}
              </strong>
              <span>{when(view.at)}</span>
            </div>
            <div>
              <span>{t("Strike")}</span>
              <strong>
                {view.strike ? formatUsd(view.strike, locale) : "—"}
              </strong>
              <span>
                {view.comparator === "above"
                  ? t("YES if the price is above it")
                  : view.comparator === "below"
                    ? t("YES if the price is below it")
                    : null}
              </span>
            </div>
          </div>
          {rows([
            [t("Proposed outcome"), outcome(view.outcome)],
            [t("Retrieved"), when(view.retrievedAt)],
            [t("Data"), view.request && link(view.request)],
            [t("Market rules"), view.rules && link(view.rules)],
            [
              t("Recorded responses"),
              view.sources.length > 0 && (
                <ul className="evidence-sources">
                  {view.sources.map((s, i) => (
                    <li key={i}>{link(s)}</li>
                  ))}
                </ul>
              ),
            ],
          ])}
          <a
            className="price-reference-attribution"
            href="https://www.coingecko.com/"
            target="_blank"
            rel="noopener noreferrer"
          >
            {t("Price data provided by CoinGecko")}
          </a>
        </>
      );
    if (view.kind === "result")
      return (
        <>
          <p className="evidence-result">{view.result}</p>
          {rows([
            [t("Proposed outcome"), outcome(view.outcome)],
            [t("Played"), when(view.playedAt)],
            [t("Observed"), when(view.observedAt)],
            [
              t("Sources"),
              view.sources.length > 0 && (
                <ul className="evidence-sources">
                  {view.sources.map((s, i) => (
                    <li key={i}>{link(s)}</li>
                  ))}
                </ul>
              ),
            ],
          ])}
          {view.notes.length > 0 && anyRows(view.notes)}
        </>
      );
    return anyRows(view.rows);
  }

  const title = !view
    ? t("Evidence")
    : view.kind === "live"
      ? `${view.home} ${view.score.home}–${view.score.away} ${view.away}`
      : view.kind === "withdrawn"
        ? t("Markets withdrawn")
        : view.kind === "price"
          ? t("{asset} price", { asset: view.asset })
          : view.kind === "result"
            ? t("Result")
            : t("Evidence");

  return (
    <>
      <button
        type="button"
        className="text-button rules-dialog-trigger"
        onClick={() => dialog.current?.showModal()}
      >
        {t("Read evidence")}
      </button>
      <dialog
        ref={dialog}
        className="rules-dialog evidence-dialog"
        aria-labelledby={titleId}
        onClick={(e) => {
          if (e.target === dialog.current) dialog.current?.close();
        }}
      >
        <div className="rules-dialog-head">
          <div>
            <p className="ui-eyebrow">{t("Settlement evidence")}</p>
            <h2 id={titleId}>{title}</h2>
          </div>
          <button
            type="button"
            className="rules-dialog-close"
            aria-label={t("Close")}
            onClick={() => dialog.current?.close()}
          >
            ×
          </button>
        </div>
        <div className="rules-dialog-body">
          {!result && <p role="status">{t("Checking evidence…")}</p>}
          {result?.state === "verified" && (
            <p className="ui-badge ui-badge-yes">
              {t("Matches the on-chain evidence hash")}
            </p>
          )}
          {result?.state === "mismatch" && (
            <p className="ui-notice" role="alert">
              {t(
                "This document does not match the hash recorded on chain. Don't rely on it.",
              )}
            </p>
          )}
          {result?.state === "unavailable" && (
            <p className="ui-notice">
              {t(
                "The evidence could not be loaded. Download it and compare the SHA-256.",
              )}
            </p>
          )}
          {result?.state === "verified" && !view && (
            <p className="rules-dialog-lead">
              {t(
                "This evidence is a file, so it isn't shown here. Open it to see it.",
              )}
            </p>
          )}
          {view && body(view)}
        </div>
        <div className="rules-dialog-foot evidence-dialog-foot">
          <code title={fingerprint}>SHA-256 {shortId(fingerprint)}</code>
          <a
            className="ui-btn ui-btn-primary"
            href={url}
            target="_blank"
            rel="noopener noreferrer"
          >
            {uri.startsWith("ar://")
              ? t("See on Arweave ↗")
              : t("Open original document ↗")}
          </a>
        </div>
      </dialog>
    </>
  );
}
