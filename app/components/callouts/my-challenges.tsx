"use client";
/** Every challenge you sent or received, open or closed. Open ones come from
 * the chain; accepted, withdrawn and expired ones from the indexer, because
 * their accounts are closed. */
import Link from "next/link";
import { useEffect, useMemo, useState, type CSSProperties } from "react";
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { BN } from "@anchor-lang/core";
import { PublicKey } from "@solana/web3.js";
import {
  buildChallengeHistory,
  type ChallengeEntry,
  type ChallengeStatus,
} from "../../lib/challenge-history";
import {
  challengePath,
  closedHow,
  openChallengesFor,
} from "../../lib/challenges";
import { displayMetadata } from "../../lib/collateral-display";
import { INDEXER_ENABLED } from "../../lib/graphql/client";
import { getWalletChallenges } from "../../lib/graphql/challenges";
import {
  getOutcomiaAccounts,
  getOutcomiaReadProgram,
  transactionExplorerUrl,
  type MarketMetadataAccount,
} from "../../lib/outcomia";
import type { PredictionMarketAccount } from "../../lib/prediction";
import { GameDayTabs } from "../gameday/gameday-tabs";
import { Pagination, usePage } from "../pagination";
import { useI18n } from "../preferences-provider";
import { CallerName } from "./caller-name";
import { CalloutShell } from "./callout-view";

type Tab = "received" | "sent";
type Filter = ChallengeStatus | "all";
const STATUSES: ChallengeStatus[] = [
  "open",
  "accepted",
  "withdrawn",
  "expired",
];
const STATUS_LABELS: Record<ChallengeStatus, string> = {
  open: "Open",
  accepted: "Accepted",
  withdrawn: "Withdrawn",
  expired: "Expired",
};

interface MarketInfo {
  name: string;
  close: number;
  payout: BN;
}

export function MyChallenges() {
  const { t, locale } = useI18n();
  const { connection } = useConnection();
  const owner = useWallet().publicKey;
  const reader = useMemo(
    () => getOutcomiaReadProgram(connection),
    [connection],
  );
  const [entries, setEntries] = useState<ChallengeEntry[] | null>(null);
  const [markets, setMarkets] = useState<Map<string, MarketInfo>>(new Map());
  const [partial, setPartial] = useState(false);
  const [issue, setIssue] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("received");
  const [filter, setFilter] = useState<Filter>("all");

  useEffect(() => {
    let dead = false;
    if (!owner) {
      setEntries(null);
      return;
    }
    setEntries(null);
    setIssue(null);
    (async () => {
      const wallet = owner.toBase58();
      const [open, history] = await Promise.all([
        openChallengesFor(reader, owner),
        INDEXER_ENABLED
          ? getWalletChallenges(wallet).catch(() => null)
          : Promise.resolve(null),
      ]);
      // Market names, close times and payouts for every challenge listed.
      const keys = [
        ...new Set([
          ...open.map((o) => o.account.market.toBase58()),
          ...(history ?? []).map((e) => e.accounts.market).filter(Boolean),
        ]),
      ];
      const a = getOutcomiaAccounts(reader);
      const accounts = (await Promise.all(
        keys.map((k) =>
          a.predictionMarket.fetchNullable(new PublicKey(k)).catch(() => null),
        ),
      )) as (PredictionMarketAccount | null)[];
      const meta = await Promise.all(
        accounts.map((m) =>
          m
            ? a.marketMetadata.fetchNullable(m.metadata).catch(() => null)
            : null,
        ),
      );
      const info = new Map<string, MarketInfo>();
      keys.forEach((k, i) => {
        const m = accounts[i];
        if (!m) return;
        const md = meta[i]
          ? (displayMetadata(meta[i]) as MarketMetadataAccount)
          : null;
        info.set(k, {
          name: md?.displayName || k,
          close: "open" in m.status ? m.closeTs.toNumber() : 0,
          payout: m.payoutPerContract,
        });
      });
      const list = buildChallengeHistory(
        wallet,
        history ?? [],
        open.map(({ address, account: c }) => ({
          address: address.toBase58(),
          market: c.market.toBase58(),
          creator: c.creator.toBase58(),
          invitee: c.invitee.toBase58(),
          outcome: "yes" in c.outcome ? "yes" : "no",
          price: c.price.toString(),
          quantity: c.quantity.toString(),
          challengeId: c.challengeId.toString(),
          createdAt: c.createdAt.toNumber(),
        })),
        (market) => info.get(market)?.close ?? null,
        Math.floor(Date.now() / 1000),
      );
      // Closed moments ago and not indexed yet: read how it ended from the
      // account's last transaction.
      await Promise.all(
        list
          .filter((e) => e.pending)
          .slice(0, 10)
          .map(async (e) => {
            try {
              const [last] = await connection.getSignaturesForAddress(
                new PublicKey(e.address),
                { limit: 1 },
                "confirmed",
              );
              if (!last) return;
              const tx = await connection.getTransaction(last.signature, {
                maxSupportedTransactionVersion: 0,
                commitment: "confirmed",
              });
              const how = closedHow(tx?.meta?.logMessages);
              if (!how) return;
              const payer = tx?.transaction.message
                .getAccountKeys()
                .get(0)
                ?.toBase58();
              e.status =
                how === "accepted"
                  ? "accepted"
                  : payer === e.creator
                    ? "withdrawn"
                    : "expired";
              if (how === "accepted") e.acceptor = payer ?? null;
              e.closedAt = last.blockTime ?? null;
              e.pending = false;
            } catch {
              /* Shown once the index catches up. */
            }
          }),
      );
      return {
        list: list.filter((e) => !e.pending),
        info,
        partial: history === null,
      };
    })()
      .then((r) => {
        if (dead) return;
        setEntries(r.list);
        setMarkets(r.info);
        setPartial(r.partial);
      })
      .catch((cause) => {
        if (!dead)
          setIssue(cause instanceof Error ? cause.message : String(cause));
      });
    return () => {
      dead = true;
    };
  }, [owner, reader, connection]);

  const inTab = (entries ?? []).filter((e) => e.role === tab);
  const counts = useMemo(() => {
    const c: Record<string, number> = { all: inTab.length };
    for (const e of inTab) c[e.status] = (c[e.status] ?? 0) + 1;
    return c;
  }, [inTab]);
  const shown = inTab.filter((e) => filter === "all" || e.status === filter);
  const page = usePage(shown, `${tab}|${filter}`);
  const tabCount = (role: Tab) =>
    (entries ?? []).filter((e) => e.role === role).length;
  const waiting = (entries ?? []).filter(
    (e) => e.role === "received" && e.status === "open",
  ).length;

  const cents = (e: ChallengeEntry) => {
    const payout = markets.get(e.market)?.payout;
    return e.price && payout
      ? new BN(e.price).muln(100).div(payout).toString()
      : null;
  };
  const date = (seconds: number | null) =>
    seconds
      ? new Date(seconds * 1000).toLocaleString(locale, {
          day: "numeric",
          month: "short",
          hour: "2-digit",
          minute: "2-digit",
        })
      : "—";

  return (
    <CalloutShell wide>
      <GameDayTabs active="challenges" />
      <header className="mc-head">
        <h1 className="ui-h2">{t("My challenges")}</h1>
        <p className="ui-lead">
          {t(
            "Challenges you sent and ones sent to your wallet, with what happened to each.",
          )}
        </p>
      </header>

      {!owner ? (
        <div className="cx-empty">
          <p>{t("Connect your wallet to see your challenges.")}</p>
        </div>
      ) : (
        <>
          <div className="mc-tabs" role="tablist" aria-label={t("Challenges")}>
            {(["received", "sent"] as const).map((r) => (
              <button
                key={r}
                type="button"
                role="tab"
                aria-selected={tab === r}
                onClick={() => {
                  setTab(r);
                  setFilter("all");
                }}
              >
                {t(r === "received" ? "Received" : "Sent")}{" "}
                <small>{entries ? tabCount(r) : "—"}</small>
                {r === "received" && waiting > 0 && (
                  <span
                    className="mc-dot"
                    aria-label={t("{value0} waiting for you", {
                      value0: waiting,
                    })}
                  >
                    {waiting}
                  </span>
                )}
              </button>
            ))}
          </div>
          <div className="cx-chips" role="group" aria-label={t("Status")}>
            {(["all", ...STATUSES] as const).map((s) =>
              s === "all" || counts[s] ? (
                <button
                  key={s}
                  type="button"
                  aria-pressed={filter === s}
                  data-status={s}
                  onClick={() => setFilter(s)}
                >
                  {t(s === "all" ? "All" : STATUS_LABELS[s])}{" "}
                  <small>{counts[s] ?? 0}</small>
                </button>
              ) : null,
            )}
          </div>

          {issue && <p role="alert">{t(issue)}</p>}
          {partial && (
            <p className="callout-fine" role="status">
              {t(
                "History is unavailable right now, so only open challenges are shown.",
              )}
            </p>
          )}
          {!entries && !issue && (
            <ul className="mc-list" aria-hidden="true">
              {[0, 1, 2].map((i) => (
                <li key={i} className="mc-row cx-skeleton" />
              ))}
            </ul>
          )}
          {entries && shown.length === 0 && (
            <div className="cx-empty">
              <p>
                {tab === "received"
                  ? t("No challenges sent to your wallet yet.")
                  : t("You haven't sent a challenge yet.")}
              </p>
              <Link className="ui-btn ui-btn-primary" href="/gameday/callouts">
                {t("Call a friend")}
              </Link>
            </div>
          )}
          <ul className="mc-list" id="mc-list">
            {page.slice.map((e, i) => {
              const market = markets.get(e.market);
              const price = cents(e);
              const actionable =
                e.status === "open" ||
                (e.status === "expired" && e.role === "sent" && !e.closedAt);
              const href =
                e.challengeId && e.creator
                  ? challengePath(
                      new PublicKey(e.market),
                      new PublicKey(e.creator),
                      new BN(e.challengeId),
                    )
                  : null;
              return (
                <li
                  key={e.address}
                  className="mc-row"
                  data-status={e.status}
                  style={{ "--i": i } as CSSProperties}
                >
                  <div className="mc-main">
                    <span className="mc-status" data-status={e.status}>
                      {t(STATUS_LABELS[e.status])}
                    </span>
                    <strong>{market?.name ?? t("Prediction market")}</strong>
                    <span className="mc-terms">
                      {e.outcome
                        ? t("{value0} at {value1}¢ × {value2}", {
                            value0: t(e.outcome === "yes" ? "YES" : "NO"),
                            value1: price ?? "—",
                            value2: e.quantity ?? "—",
                          })
                        : "—"}
                    </span>
                  </div>
                  <div className="mc-who">
                    {e.role === "received" ? (
                      <>
                        <small>{t("From")}</small>
                        <CallerName wallet={e.creator} />
                      </>
                    ) : e.acceptor ? (
                      <>
                        <small>{t("Accepted by")}</small>
                        <CallerName wallet={e.acceptor} />
                      </>
                    ) : (
                      <>
                        <small>{t("Sent to")}</small>
                        <span className="mc-mono">
                          {e.invitee
                            ? `${e.invitee.slice(0, 4)}…${e.invitee.slice(-4)}`
                            : "—"}
                        </span>
                      </>
                    )}
                  </div>
                  <div className="mc-when">
                    <small>{t("Created")}</small>
                    <span>{date(e.createdAt)}</span>
                    {e.closedAt && (
                      <>
                        <small>{t(STATUS_LABELS[e.status])}</small>
                        <span>{date(e.closedAt)}</span>
                      </>
                    )}
                  </div>
                  <div className="mc-actions">
                    {actionable && href ? (
                      <Link className="ui-btn ui-btn-primary" href={href}>
                        {e.role === "received" && e.status === "open"
                          ? t("Review and accept")
                          : t("Open challenge")}
                      </Link>
                    ) : (
                      <Link
                        className="ui-btn"
                        href={`/predictions/${e.market}`}
                      >
                        {t("View market")}
                      </Link>
                    )}
                    {e.signature && (
                      <a
                        className="mc-link"
                        href={transactionExplorerUrl(e.signature)}
                        target="_blank"
                        rel="noreferrer"
                      >
                        {t("View transaction ↗")}
                      </a>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
          <Pagination
            page={page.page}
            pages={page.pages}
            total={page.total}
            onPage={page.setPage}
            targetId="mc-list"
          />
        </>
      )}
    </CalloutShell>
  );
}
