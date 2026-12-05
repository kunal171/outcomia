"use client";
import { useIndexerUpdates } from "../use-indexer-updates";
import { useEffect, useMemo, useState, useRef } from "react";
import Link from "next/link";
import { useConnection } from "@solana/wallet-adapter-react";
import { AppHeader } from "../app-header";
import { Pagination, usePage } from "../pagination";
import {
  getOutcomiaReadProgram,
  type MarketMetadataAccount,
} from "../../lib/outcomia";
import { fetchDecodedMany } from "../../lib/batched-accounts";
import { accountInfos } from "../../lib/indexed-accounts";
import {
  MULTI_OUTCOME_ENABLED,
  multiAccounts,
  multiMarketPda,
  statusLabel,
  statusOf,
  type MultiMarket,
} from "../../lib/multi-outcome";
import { visibleMarket } from "../../lib/market-visibility";
import { isClubMultiMarket } from "../../lib/clubs";
import { MarketCard } from "../market-card";
import { MarketResult } from "../market-result";
import { largestAmount, readableAmount } from "../../lib/market-display";
import { useI18n } from "../preferences-provider";
import "./multi-outcome.css";

/** Every visible multi-outcome market, refreshed on indexer updates.
 * `enabled = false` skips the fetch (e.g. on a binary market's detail page). */
export function useMultiOutcomeMarkets(enabled = true) {
  const { connection } = useConnection();
  const p = useMemo(() => getOutcomiaReadProgram(connection), [connection]);
  const [rows, setRows] = useState<
    { address: string; name: string; symbol?: string; market: MultiMarket }[]
  >([]);
  const [error, setError] = useState("");
  const active = MULTI_OUTCOME_ENABLED && enabled;
  const [loading, setLoading] = useState(active);
  const [revision, setRevision] = useState(0);
  // Live updates reload in the background; the list stays on screen.
  const quiet = useRef(-1);
  useIndexerUpdates(() => setRevision((v) => (quiet.current = v + 1)));
  useEffect(() => {
    if (!active) return;
    let live = true;
    if (revision !== quiet.current) {
      setLoading(true);
      setError("");
    }
    void (async () => {
      try {
        // Club markets are listed on their club's page.
        const records = (
          await multiAccounts(p).multiOutcomeMarket.all()
        ).filter((r) => !isClubMultiMarket(r.publicKey, r.account.marketId));
        for (const r of records)
          if (
            !multiMarketPda(Uint8Array.from(r.account.marketId)).equals(
              r.publicKey,
            )
          )
            throw new Error("Invalid market identity.");
        // Every market's metadata in one batched read, not one per market.
        const labels = await fetchDecodedMany(
          (keys) => accountInfos(connection, keys),
          (data) =>
            p.coder.accounts.decode<MarketMetadataAccount>(
              "marketMetadata",
              data,
            ),
          p.programId,
          records.map((r) => r.account.metadata),
        );
        const result = records.map((r, index) => {
          const metadata = labels[index];
          if (metadata && !metadata.market.equals(r.publicKey))
            throw new Error("Invalid market metadata.");
          return {
            address: r.publicKey.toBase58(),
            name: metadata?.displayName ?? r.publicKey.toBase58(),
            symbol: metadata?.quoteSymbol,
            market: r.account,
          };
        });
        if (live)
          setRows(result.filter((r) => visibleMarket(r.address, r.name)));
      } catch (e) {
        if (live) setError(e instanceof Error ? e.message : String(e));
      } finally {
        if (live) setLoading(false);
      }
    })();
    return () => {
      live = false;
    };
  }, [p, connection, revision, active]);
  return {
    rows,
    error,
    loading,
    refresh: () => setRevision((v) => v + 1),
  };
}

export type MultiOutcomeRow = ReturnType<
  typeof useMultiOutcomeMarkets
>["rows"][number];

/** A multi-outcome market in a list, on the shared market card chassis. */
export function MultiOutcomeCard({
  row,
  now,
}: {
  row: MultiOutcomeRow;
  /** Unix seconds; when given, an open market past its close reads expired and shows a countdown. */
  now?: number;
}) {
  const { t } = useI18n();
  const labels = row.market.terms.outcomeLabels;
  const status = statusOf(row.market);
  const closeTs = row.market.terms.closeTs.toNumber();
  const ended = now !== undefined && status === "open" && now >= closeTs;
  const rest = labels.slice(3);
  return (
    <MarketCard
      kind="multi"
      href={`/predictions/multi/${row.address}`}
      title={row.name}
      status={ended ? "expired" : status}
      statusText={t(ended ? "Expired" : statusLabel(row.market))}
      closeTs={closeTs}
      now={now}
      result={
        <MarketResult
          final={row.market.finalOutcome}
          proposed={row.market.proposal?.outcome}
          labels={labels}
        />
      }
      facts={[
        {
          label: t("Contracts"),
          value: readableAmount(largestAmount(row.market.supplies), 0),
        },
        { label: t("Outcomes"), value: String(labels.length) },
      ]}
      chips={
        <ul
          className="market-card-chips multi-market-outcomes"
          aria-label={t("Outcomes")}
        >
          {labels.slice(0, 3).map((label) => (
            <li key={label}>{label}</li>
          ))}
          {rest.length > 0 && (
            <li className="market-card-more" title={rest.join(", ")}>
              <span aria-hidden="true">{`+${rest.length}`}</span>
              <span className="sr-only">{rest.join(", ")}</span>
            </li>
          )}
        </ul>
      }
    />
  );
}

export function MultiOutcomeMarkets() {
  const { t } = useI18n();
  const { rows, error, loading, refresh } = useMultiOutcomeMarkets();
  // 12 fills the card grid evenly at 1, 2 and 3 columns.
  const paged = usePage(rows, "", 12);
  // Countdowns and the expired badge refresh every 30 seconds, as on the main list.
  const [now, setNow] = useState(() => Date.now() / 1000);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now() / 1000), 30_000);
    return () => clearInterval(timer);
  }, []);
  return (
    <div className="app-shell">
      <AppHeader />
      <main className="route-shell multi-outcome">
        <Link className="text-button" href="/predictions">
          {t("← Prediction markets")}
        </Link>
        <header className="ui-page-head multi-list-head" id="multi-list">
          <div>
            <p className="ui-eyebrow">{t("Multi-outcome")}</p>
            <h1 className="ui-title">{t("Multi-outcome markets")}</h1>
            <p className="ui-lead">
              {t(
                "2–8 named outcomes. One winner. One collateral token backs each complete set.",
              )}
            </p>
          </div>
          <div className="ui-actions">
            <button
              type="button"
              className="ui-btn"
              onClick={refresh}
              disabled={loading || !MULTI_OUTCOME_ENABLED}
            >
              {t("Refresh")}
            </button>
            <Link
              className="ui-btn ui-btn-primary"
              href="/predictions/multi/new"
            >
              {t("Create a market")}
            </Link>
          </div>
        </header>
        {!MULTI_OUTCOME_ENABLED && (
          <p role="status">
            {t(
              "Multi-outcome trading is awaiting deployment verification on devnet. Creation and trading are disabled.",
            )}
          </p>
        )}
        {loading && <p role="status">{t("Loading markets…")}</p>}
        {error && <p role="alert">{error}</p>}
        {!loading && !error && MULTI_OUTCOME_ENABLED && rows.length === 0 && (
          <p>{t("No multi-outcome markets found.")}</p>
        )}
        <div className="ui-grid multi-market-grid market-card-grid">
          {paged.slice.map((r) => (
            <MultiOutcomeCard key={r.address} row={r} now={now} />
          ))}
        </div>
        <Pagination
          page={paged.page}
          pages={paged.pages}
          total={paged.total}
          size={paged.size}
          onPage={paged.setPage}
          targetId="multi-list"
        />
      </main>
    </div>
  );
}
