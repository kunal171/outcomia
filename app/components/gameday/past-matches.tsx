"use client";
/** Finished GameDay matches: the final score, how each pre-match market
 * settled, and the match's GameDay live markets. */
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { useConnection } from "@solana/wallet-adapter-react";
import type { Program } from "@anchor-lang/core";
import { PublicKey } from "@solana/web3.js";
import {
  getOutcomiaReadProgram,
  type MarketMetadataAccount,
} from "../../lib/outcomia";
import { pastFixtures, type Fixture } from "../../lib/gameday-fixtures";
import {
  liveMarketsByFixture,
  liveState,
  type LiveOutcome,
  type LiveState,
} from "../../lib/gameday-live";
import type { PredictionMarketAccount } from "../../lib/prediction";
import { useI18n } from "../preferences-provider";
import { GameDayShell } from "./gameday-page";
import { GameDayTabs } from "./gameday-tabs";
import { TeamLogo } from "./team-logo";
import { useGameDayFixtures } from "./use-fixtures";

interface Result {
  address: string;
  /** A metadata name; pre-match markets use their label instead. */
  name: string | null;
  state: LiveState;
  outcome: LiveOutcome | null;
}
interface MatchResults {
  /** Pre-match markets, by address. */
  markets: Map<string, Result>;
  /** GameDay live markets, by match id. */
  live: Map<number, Result[]>;
}
type Readers = {
  predictionMarket: {
    fetchMultiple(k: PublicKey[]): Promise<(PredictionMarketAccount | null)[]>;
  };
  marketMetadata: {
    fetchMultiple(k: PublicKey[]): Promise<(MarketMetadataAccount | null)[]>;
  };
};

async function readResults(
  p: Program,
  fixtures: readonly Fixture[],
  now: number,
): Promise<MatchResults> {
  const byFixture = await liveMarketsByFixture(p);
  const pre = fixtures.flatMap((f) =>
    f.markets.map((m) => new PublicKey(m.address)),
  );
  const live = fixtures.flatMap((f) => byFixture.get(f.fixtureId) ?? []);
  const a = p.account as unknown as Readers;
  const markets = await a.predictionMarket.fetchMultiple([...pre, ...live]);
  const metas = await a.marketMetadata.fetchMultiple(
    markets.slice(pre.length).map((m) => m?.metadata ?? PublicKey.default),
  );
  const result = (
    address: PublicKey,
    m: PredictionMarketAccount,
    meta: MarketMetadataAccount | null,
  ): Result => ({
    address: address.toBase58(),
    name: meta?.displayName || null,
    state: liveState(m, now),
    outcome:
      (Object.keys(m.finalOutcome ?? m.proposal?.outcome ?? {})[0] as
        LiveOutcome | undefined) ?? null,
  });
  const out: MatchResults = { markets: new Map(), live: new Map() };
  pre.forEach((address, i) => {
    const m = markets[i];
    if (m) out.markets.set(address.toBase58(), result(address, m, null));
  });
  for (const f of fixtures) {
    const rows = (byFixture.get(f.fixtureId) ?? []).flatMap((address) => {
      const i = pre.length + live.indexOf(address);
      const m = markets[i];
      return m ? [result(address, m, metas[i - pre.length])] : [];
    });
    rows.sort((x, y) =>
      (x.name ?? x.address).localeCompare(y.name ?? y.address, undefined, {
        numeric: true,
      }),
    );
    if (rows.length) out.live.set(f.fixtureId, rows);
  }
  return out;
}

export function PastMatches() {
  return (
    <GameDayShell>
      <PastMatchesContent />
    </GameDayShell>
  );
}

function PastMatchesContent() {
  const { t, locale } = useI18n();
  const { connection } = useConnection();
  const reader = useMemo(
    () => getOutcomiaReadProgram(connection),
    [connection],
  );
  const fixtures = useGameDayFixtures();
  // Past matches don't change, so the time is read once per list.
  const past = useMemo(
    () => (fixtures ? pastFixtures(fixtures, Date.now() / 1000) : null),
    [fixtures],
  );
  const [results, setResults] = useState<MatchResults | null>(null);
  const [failed, setFailed] = useState(false);
  const key = past?.map((f) => f.fixtureId).join(",");

  useEffect(() => {
    if (!past?.length) return;
    let dead = false;
    readResults(reader, past, Date.now() / 1000)
      .then((r) => {
        if (dead) return;
        setResults(r);
        setFailed(false);
      })
      .catch(() => !dead && setFailed(true));
    return () => {
      dead = true;
    };
    // `key` stands for `past`, which is a new array on every fixtures poll.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reader, key]);

  const outcomeName: Record<LiveOutcome, string> = {
    yes: t("YES"),
    no: t("NO"),
    invalid: t("Invalid"),
  };
  const outcomeBadge: Record<LiveOutcome, string> = {
    yes: "ui-badge-yes",
    no: "ui-badge-no",
    invalid: "",
  };
  const stateNote: Partial<Record<LiveState, string>> = {
    paid: t("Paid out"),
    result: t("Result in"),
  };

  function resultLine(r: Result | undefined, name: string, address: string) {
    const settled = r?.outcome && (r.state === "paid" || r.state === "result");
    return (
      <li key={address} className="gd-past-market">
        <span className="gd-past-name">{name}</span>
        <div className="gd-past-meta">
          <span className="gd-past-result">
            {settled && r.outcome && (
              <span className={`ui-badge ${outcomeBadge[r.outcome]}`}>
                {outcomeName[r.outcome]}
              </span>
            )}
            <span className="gd-note gd-past-status">
              {settled
                ? stateNote[r.state]
                : r
                  ? t("Waiting for the result")
                  : results
                    ? t("Result unavailable")
                    : t("Loading…")}
            </span>
          </span>
          <Link className="gd-past-link" href={`/predictions/${address}`}>
            {t("View market")}
            <span className="sr-only"> · {name}</span>
            <span aria-hidden="true"> ↗</span>
          </Link>
        </div>
      </li>
    );
  }

  return (
    <div className="gd gd-past-page">
      <GameDayTabs active="past" />
      <section className="gd-section gd-live" aria-labelledby="gd-past-title">
        <div className="gd-section-head">
          <h1 id="gd-past-title" className="ui-h2">
            {t("Past matches")}
          </h1>
          <p className="ui-lead">
            {t(
              "Finished matches with the final score, how each market settled, and the GameDay live markets traded during the match.",
            )}
          </p>
        </div>
        {past === null ? (
          <p className="gd-note">{t("Loading…")}</p>
        ) : past.length === 0 ? (
          <p className="gd-note">{t("No finished matches yet.")}</p>
        ) : (
          <>
            {failed && (
              <p className="gd-note" role="alert">
                {t("Market results could not be loaded. Try again shortly.")}
              </p>
            )}
            <div className="gd-live-grid gd-past-grid">
              {past.map((f) => {
                const live = results?.live.get(f.fixtureId) ?? [];
                return (
                  <article
                    key={f.fixtureId}
                    className="ui-card gd-fixture gd-past-card"
                  >
                    <div className="gd-fixture-head">
                      <p className="ui-eyebrow">{f.competition}</p>
                      {f.status?.state === "post" && (
                        <span className="ui-badge">{t("Full time")}</span>
                      )}
                    </div>
                    <h2 className="gd-teams">
                      {(["home", "away"] as const).map((side, i) => (
                        <span key={side} className="gd-team">
                          <TeamLogo logo={f.logos[side]} />
                          <span className="gd-team-name">
                            {side === "home" ? f.home : f.away}
                          </span>
                          {f.status && f.status.state !== "pre" && (
                            <span className="gd-team-score">
                              {f.status[side]}
                            </span>
                          )}
                          {i === 0 && <span className="sr-only"> v </span>}
                        </span>
                      ))}
                    </h2>
                    <p className="gd-note">
                      {new Date(f.kickoff * 1000).toLocaleString(locale, {
                        weekday: "short",
                        day: "numeric",
                        month: "short",
                        hour: "2-digit",
                        minute: "2-digit",
                      })}
                    </p>
                    {f.markets.length > 0 && (
                      <div className="gd-fixture-market">
                        <p className="gd-past-label">{t("Before kickoff")}</p>
                        <ul className="gd-past-list">
                          {f.markets.map((m) =>
                            resultLine(
                              results?.markets.get(m.address),
                              t(m.label),
                              m.address,
                            ),
                          )}
                        </ul>
                      </div>
                    )}
                    {(f.live || live.length > 0) && (
                      <div className="gd-fixture-market">
                        <details className="gd-past-live" open>
                          <summary>
                            {results
                              ? t("GameDay live markets ({value0})", {
                                  value0: live.length,
                                })
                              : t("GameDay live")}
                          </summary>
                          {live.length > 0 ? (
                            <ul className="gd-past-list">
                              {live.map((r) =>
                                resultLine(
                                  r,
                                  r.name ?? r.address.slice(0, 8),
                                  r.address,
                                ),
                              )}
                            </ul>
                          ) : (
                            <p className="gd-note">
                              {failed
                                ? t(
                                    "Market results could not be loaded. Try again shortly.",
                                  )
                                : results
                                  ? t("No live market results available.")
                                  : t("Loading…")}
                            </p>
                          )}
                        </details>
                        <div className="ui-actions">
                          <Link
                            className="ui-btn"
                            href={`/gameday/match/${f.fixtureId}`}
                          >
                            {t("Open the match page")}
                          </Link>
                        </div>
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          </>
        )}
      </section>
    </div>
  );
}
