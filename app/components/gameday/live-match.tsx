"use client";
/** GameDay live: one match's in-play markets. Admins and their bots pause a
 * market the moment something happens on the pitch, send its open orders
 * back, reopen it, and settle it as soon as the result is known. The payout
 * follows 15 minutes later, after the dispute window. */
import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useAnchorWallet, useConnection } from "@solana/wallet-adapter-react";
import type { AnchorProvider, Program } from "@anchor-lang/core";
import { PublicKey, type TransactionInstruction } from "@solana/web3.js";
import { useI18n } from "../preferences-provider";
import { useNetworkWallet } from "../network-wallet-provider";
import { useProtocolRole } from "../protocol-role-provider";
import {
  getOutcomiaProgram,
  getOutcomiaReadProgram,
  type MarketMetadataAccount,
} from "../../lib/outcomia";
import { fixtureStage } from "../../lib/gameday-fixtures";
import { TeamLogo } from "./team-logo";
import { useGameDayFixtures } from "./use-fixtures";
import {
  bestBuyPrice,
  bestSellPrice,
  readSharedBook,
  sharedBookPda,
  type SharedBook,
} from "../../lib/shared";
import { bookChance } from "../../lib/prediction-series";
import { marketDisputePda } from "../../lib/disputes";
import type { PredictionMarketAccount } from "../../lib/prediction";
import {
  cancelAllLive,
  isLiveOperator,
  isSettled,
  liveMarketsOf,
  liveOrder,
  liveState,
  packTransactions,
  pauseLive,
  payoutAt,
  resumeLive,
  settleLive,
  type LiveOutcome,
  type LiveState,
} from "../../lib/gameday-live";
import { EvidenceField, type Evidence } from "../prediction/evidence-field";
import { GameDayShell } from "./gameday-page";

interface Row {
  address: PublicKey;
  market: PredictionMarketAccount;
  name: string;
  book: SharedBook | null;
  /** The market's dispute window in seconds. */
  window: number;
}
type Readers = {
  predictionMarket: {
    fetchMultiple(k: PublicKey[]): Promise<(PredictionMarketAccount | null)[]>;
  };
  marketMetadata: {
    fetchMultiple(k: PublicKey[]): Promise<(MarketMetadataAccount | null)[]>;
  };
  sharedBook: { fetchMultiple(k: PublicKey[]): Promise<(SharedBook | null)[]> };
  marketDispute: {
    fetchMultiple(
      k: PublicKey[],
    ): Promise<({ windowSeconds: { toNumber(): number } } | null)[]>;
  };
};

async function readRows(p: Program, fixtureId: number): Promise<Row[]> {
  const addresses = await liveMarketsOf(p, fixtureId);
  if (!addresses.length) return [];
  const a = p.account as unknown as Readers;
  const markets = await a.predictionMarket.fetchMultiple(addresses);
  const [metas, books, disputes] = await Promise.all([
    a.marketMetadata.fetchMultiple(
      markets.map((m) => m?.metadata ?? PublicKey.default),
    ),
    a.sharedBook.fetchMultiple(addresses.map(sharedBookPda)),
    a.marketDispute.fetchMultiple(addresses.map(marketDisputePda)),
  ]);
  return addresses
    .flatMap((address, i) => {
      const market = markets[i];
      if (!market) return [];
      return [
        {
          address,
          market,
          name: metas[i]?.displayName || address.toBase58().slice(0, 8),
          book: books[i],
          window: disputes[i]?.windowSeconds.toNumber() ?? 0,
        },
      ];
    })
    .sort((x, y) => x.name.localeCompare(y.name, undefined, { numeric: true }));
}

/** YES chance from the book: the midpoint, or whichever side exists. */
function chance(book: SharedBook | null) {
  if (!book) return null;
  const payout = Number(book.payoutPerContract.toString());
  const n = (v: { toString(): string } | null) =>
    v === null ? null : Number(v.toString()) / payout;
  return bookChance(
    n(bestSellPrice(book, "yes")),
    n(bestBuyPrice(book, "yes")),
  );
}
const outcomeOf = (m: PredictionMarketAccount) =>
  Object.keys(m.finalOutcome ?? m.proposal?.outcome ?? {})[0] as
    LiveOutcome | undefined;

/** The time in Unix seconds, updated every 5 seconds. */
function useNow() {
  const [now, setNow] = useState(() => Date.now() / 1000);
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now() / 1000), 5_000);
    return () => window.clearInterval(id);
  }, []);
  return now;
}

export function LiveMatch({ fixtureId }: { fixtureId: number }) {
  return (
    <GameDayShell>
      <LiveMatchContent fixtureId={fixtureId} />
    </GameDayShell>
  );
}

function LiveMatchContent({ fixtureId }: { fixtureId: number }) {
  const { t, locale } = useI18n();
  const { connection } = useConnection();
  const { chain } = useNetworkWallet();
  const reader = useMemo(
    () => getOutcomiaReadProgram(connection),
    [connection],
  );
  const now = useNow();
  const fixture = useGameDayFixtures()?.find((f) => f.fixtureId === fixtureId);
  const [rows, setRows] = useState<Row[] | null>(null);
  const [revision, setRevision] = useState(0);
  const refresh = useCallback(() => setRevision((v) => v + 1), []);

  useEffect(() => {
    let dead = false;
    const load = () =>
      readRows(reader, fixtureId)
        .then((r) => !dead && setRows(r))
        .catch(() => !dead && setRows((r) => r ?? []));
    void load();
    const id = window.setInterval(load, 10_000);
    return () => {
      dead = true;
      window.clearInterval(id);
    };
  }, [reader, fixtureId, revision]);

  const time = (s: number) =>
    new Date(s * 1000).toLocaleTimeString(locale, {
      hour: "2-digit",
      minute: "2-digit",
    });
  const stage = fixture ? fixtureStage(fixture, now) : null;
  const label: Record<LiveState, [string, string]> = {
    trading: ["ui-badge-yes", t("Trading")],
    paused: ["ui-badge-warn", t("Paused")],
    result: ["ui-badge-no", t("Result in")],
    paid: ["", t("Paid out")],
    closed: ["", t("Trading closed")],
    draft: ["", t("Not open yet")],
  };
  const outcomeName: Record<LiveOutcome, string> = {
    yes: t("YES"),
    no: t("NO"),
    invalid: t("Invalid"),
  };
  // Markets still to be decided come first; settled ones fold away below.
  const listed = (rows ?? [])
    .map((r) => ({ r, state: liveState(r.market, now) }))
    .sort((x, y) => liveOrder(x.state, y.state));
  const current = listed.filter((x) => !isSettled(x.state));
  const settled = listed.filter((x) => isSettled(x.state));

  return (
    <section
      className="gd-section gd-live gd-match"
      aria-labelledby="gd-match-title"
    >
      <div className="gd-section-head">
        <p className="ui-eyebrow">
          <Link href="/gameday">{t("GameDay")}</Link>
          {stage === "in-play" && (
            <span className="ui-badge ui-badge-no gd-in-play">
              {t("In play")}
              {fixture?.status?.clock && ` · ${fixture.status.clock}`}
            </span>
          )}
          {stage === "full-time" && (
            <span className="ui-badge">{t("Full time")}</span>
          )}
        </p>
        <h1 id="gd-match-title" className="ui-h2">
          {fixture
            ? `${fixture.home} v ${fixture.away}`
            : t("Match {value0}", { value0: fixtureId })}
        </h1>
        {fixture && (
          <p className="gd-scoreline">
            <TeamLogo logo={fixture.logos.home} />
            <span className="gd-scoreline-score">
              {fixture.status && fixture.status.state !== "pre"
                ? `${fixture.status.home}–${fixture.status.away}`
                : "v"}
            </span>
            <TeamLogo logo={fixture.logos.away} />
          </p>
        )}
        <p className="ui-lead">
          {t(
            "Markets on what happens next in this match. Trading stops the moment something happens on the pitch, and each market settles as soon as its result is known. Payouts follow 15 minutes later.",
          )}
        </p>
      </div>
      {rows === null ? (
        <p className="gd-note">{t("Loading…")}</p>
      ) : rows.length === 0 ? (
        <p className="gd-note">{t("No live markets for this match yet.")}</p>
      ) : (
        <>
          {current.length > 0 ? (
            <div className="gd-live-grid">{current.map(card)}</div>
          ) : (
            <p className="gd-note">{t("No markets are trading right now.")}</p>
          )}
          {settled.length > 0 && (
            <details className="gd-live-settled">
              <summary>
                {t("Settled markets ({value0})", { value0: settled.length })}
              </summary>
              <div className="gd-live-grid">{settled.map(card)}</div>
            </details>
          )}
        </>
      )}
      {chain === "solana" && rows && rows.length > 0 && (
        <LiveConsole rows={rows} now={now} onDone={refresh} />
      )}
    </section>
  );

  function card({ r, state }: { r: Row; state: LiveState }) {
    const [badge, text] = label[state];
    const c = chance(r.book);
    const outcome = outcomeOf(r.market);
    const proposedAt = r.market.proposal?.proposedAt.toNumber();
    return (
      <article
        key={r.address.toBase58()}
        className="ui-card gd-fixture"
        data-live={state}
      >
        <div className="gd-fixture-head">
          <p className="ui-eyebrow">{t("GameDay live")}</p>
          <span className={`ui-badge ${badge}`}>{text}</span>
        </div>
        <h3>{r.name}</h3>
        {state === "trading" && c !== null && (
          <p className="gd-live-price">
            {t("YES {value0}%", { value0: Math.round(c * 100) })}
          </p>
        )}
        {state === "paused" && (
          <p className="gd-note">
            {t(
              "Paused while the play is checked. Open orders go back to their owners before it reopens.",
            )}
          </p>
        )}
        {state === "result" && outcome && proposedAt !== undefined && (
          <p className="gd-note">
            {t("{value0}. Pays out at {value1}.", {
              value0: outcomeName[outcome],
              value1: time(
                payoutAt(
                  proposedAt,
                  r.market.resolutionDelaySeconds.toNumber(),
                  r.window,
                ),
              ),
            })}
          </p>
        )}
        {state === "paid" && outcome && (
          <p className="gd-note">
            {t("Settled {value0}.", { value0: outcomeName[outcome] })}
          </p>
        )}
        <div className="ui-actions">
          <Link
            className={`ui-btn${state === "trading" ? " ui-btn-primary" : ""}`}
            href={`/predictions/${r.address.toBase58()}`}
          >
            {state === "trading" ? t("Trade") : t("View market")}
          </Link>
        </div>
      </article>
    );
  }
}

/** Controls for admins and live operators. The bot does the same through
 * the same instructions; this is the manual fallback. */
function LiveConsole({
  rows,
  now,
  onDone,
}: {
  rows: Row[];
  now: number;
  onDone: () => void;
}) {
  const { t } = useI18n();
  const { connection } = useConnection();
  const wallet = useAnchorWallet();
  const { role } = useProtocolRole();
  const admin = role === "admin" || role === "super-admin";
  const [operator, setOperator] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [issue, setIssue] = useState<string | null>(null);
  const [settling, setSettling] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<LiveOutcome>("yes");
  const [evidence, setEvidence] = useState<Evidence | null>(null);

  useEffect(() => {
    let dead = false;
    if (!wallet || admin) {
      setOperator(false);
      return;
    }
    isLiveOperator(getOutcomiaReadProgram(connection), wallet.publicKey)
      .then((v) => !dead && setOperator(v))
      .catch(() => !dead && setOperator(false));
    return () => {
      dead = true;
    };
  }, [wallet, admin, connection]);

  if (!wallet || (!admin && !operator)) return null;
  const me = wallet.publicKey;

  async function run(
    key: string,
    build: (p: Program) => Promise<TransactionInstruction[]>,
  ) {
    if (!wallet) return;
    setIssue(null);
    setBusy(key);
    try {
      const program = getOutcomiaProgram(connection, wallet);
      const provider = program.provider as AnchorProvider;
      for (const tx of packTransactions(await build(program), me))
        await provider.sendAndConfirm(tx);
      setSettling(null);
      setEvidence(null);
    } catch (e) {
      setIssue(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
      onDone();
    }
  }
  const trading = rows.filter((r) => liveState(r.market, now) === "trading");
  // A paid-out market with no orders left needs nothing from an operator.
  const shown = rows
    .map((r) => ({ r, state: liveState(r.market, now) }))
    .filter(
      ({ r, state }) =>
        state !== "paid" || (r.book?.openOrderCount.toNumber() ?? 0) > 0,
    )
    .sort((x, y) => liveOrder(x.state, y.state));

  return (
    <section className="admin-card gd-live-console">
      <div className="card-label">{t("Live operator")}</div>
      <h2>{t("Run this match")}</h2>
      <p>
        {t(
          "Pause markets the moment something happens. Send their open orders back before reopening, and settle each one as soon as its result is known.",
        )}
      </p>
      <button
        type="button"
        className="primary-button"
        disabled={!trading.length || busy !== null}
        onClick={() =>
          void run("pause-all", (p) =>
            Promise.all(trading.map((r) => pauseLive(p, me, admin, r.address))),
          )
        }
      >
        {t("Pause all trading")}
      </button>
      <ul className="admin-list">
        {shown.map(({ r, state }) => {
          const key = r.address.toBase58();
          const orders = r.book?.openOrderCount.toNumber() ?? 0;
          const matured =
            state === "result" &&
            r.market.proposal !== null &&
            now >=
              r.market.proposal.proposedAt.toNumber() +
                r.market.resolutionDelaySeconds.toNumber();
          const canSettle =
            state === "trading" ||
            state === "paused" ||
            state === "closed" ||
            (state === "result" && !matured);
          return (
            <li key={key} className="admin-list-item gd-live-row">
              <strong>{r.name}</strong>
              <div className="ui-actions">
                {state === "trading" && (
                  <button
                    type="button"
                    className="ui-btn"
                    disabled={busy !== null}
                    onClick={() =>
                      void run(`pause-${key}`, async (p) => [
                        await pauseLive(p, me, admin, r.address),
                      ])
                    }
                  >
                    {t("Pause")}
                  </button>
                )}
                {state !== "trading" && state !== "draft" && orders > 0 && (
                  <button
                    type="button"
                    className="ui-btn"
                    disabled={busy !== null}
                    onClick={() =>
                      void run(`cancel-${key}`, async (p) => {
                        const snap = await readSharedBook(p, r.address);
                        return snap ? cancelAllLive(p, snap, me, admin) : [];
                      })
                    }
                  >
                    {t("Send back {value0} open orders", { value0: orders })}
                  </button>
                )}
                {state === "paused" && (
                  <button
                    type="button"
                    className="ui-btn"
                    disabled={busy !== null || orders > 0}
                    onClick={() =>
                      void run(`resume-${key}`, async (p) => [
                        await resumeLive(p, me, admin, r.address),
                      ])
                    }
                  >
                    {t("Reopen")}
                  </button>
                )}
                {canSettle && (
                  <button
                    type="button"
                    className="ui-btn"
                    disabled={busy !== null}
                    onClick={() => {
                      setSettling(settling === key ? null : key);
                      setEvidence(null);
                    }}
                  >
                    {state === "result" ? t("Correct the result") : t("Settle")}
                  </button>
                )}
              </div>
              {settling === key && (
                <div className="gd-live-settle">
                  <div className="ui-actions" role="radiogroup">
                    {(["yes", "no", "invalid"] as const).map((o) => (
                      <label key={o}>
                        <input
                          type="radio"
                          name={`outcome-${key}`}
                          checked={outcome === o}
                          onChange={() => setOutcome(o)}
                        />{" "}
                        {o === "yes"
                          ? t("YES")
                          : o === "no"
                            ? t("NO")
                            : t("Invalid")}
                      </label>
                    ))}
                  </div>
                  <EvidenceField
                    disabled={busy !== null}
                    onChange={setEvidence}
                  />
                  <button
                    type="button"
                    className="primary-button"
                    disabled={!evidence || busy !== null}
                    onClick={() =>
                      evidence &&
                      void run(`settle-${key}`, async (p) => [
                        await settleLive(
                          p,
                          me,
                          admin,
                          r.address,
                          outcome,
                          evidence,
                          state === "result",
                        ),
                      ])
                    }
                  >
                    {state === "result"
                      ? t("Replace the result")
                      : t("Stop trading and propose")}
                  </button>
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {busy && <p>{t("Sending…")}</p>}
      {issue && (
        <p className="transaction-message transaction-error">{issue}</p>
      )}
    </section>
  );
}
