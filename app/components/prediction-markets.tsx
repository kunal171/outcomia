"use client";
import { marketResult } from "../lib/market-results";
import { TokenSymbol } from "./token-symbol";
import { MarketTraders } from "./social/market-traders";
import { useIndexerUpdates } from "./use-indexer-updates";
import { MarketFilters } from "./market-filters";
import { MarketResult } from "./market-result";
import {
  DEFAULT_FILTERS,
  filterMarkets,
  readFilters,
  stageOf,
  writeFilters,
  type Filters,
} from "../lib/market-filter";
import { PredictionChart } from "./prediction-chart";
import { SHARED_BALANCES_ENABLED } from "../lib/shared";
import { useI18n } from "./preferences-provider";
import { visibleMarket } from "../lib/market-visibility";
import { topicOf } from "../lib/market-categories";
import { tokenLabel } from "../lib/collateral-display";
import {
  clubAccounts,
  clubMarketHref,
  clubMarketPda,
  isClubPredictionMarket,
  isPublicPredictionMarket,
} from "../lib/clubs";

import { PREDICTION_RESOLUTION_ENABLED } from "../lib/shared";
import { PredictionDetailLayout } from "./prediction-detail-layout";
import { fetchDecodedMany } from "../lib/batched-accounts";
import { createOptionalQuery } from "../lib/optional-query";
import { getMarketsWithMetadata } from "../lib/graphql/accounts";
import {
  decodeSnapshot,
  snapshotLiveMarkets,
  type MarketSnapshot,
} from "../lib/market-snapshot";
import { allLiveMarkets } from "../lib/gameday-live";
import { forgetMarkets, recentMarket, rememberMarkets } from "../lib/market-cache";
import {
  accountInfos,
  fromIndexed,
  usesIndexer,
} from "../lib/indexed-accounts";
import { LegacyRecovery } from "./legacy-recovery";
import { SharedMarket } from "./shared-market";
import { PredictionSettlement } from "./prediction-settlement";
import { MarketCard } from "./market-card";
import { PriceTicker } from "./price-reference/price-ticker";

import { useEffect, useMemo, useState, useRef } from "react";
import Link from "next/link";
import { useConnection } from "@solana/wallet-adapter-react";
import { PublicKey } from "@solana/web3.js";
import { PredictionGuide } from "./prediction-guide";
import { AppHeader } from "./app-header";
import { Pagination, usePage } from "./pagination";
import {
  MultiOutcomeCard,
  useMultiOutcomeMarkets,
} from "./multi-outcome/markets";
import { statusOf } from "../lib/multi-outcome";
import { largestAmount, readableAmount } from "../lib/market-display";
import { PredictionPositionPanel } from "./prediction-position";
import { PredictionLifecycle } from "./prediction-lifecycle";
import { PredictionBook } from "./prediction-book";
import { useProtocolRole } from "./protocol-role-provider";
import {
  predictionStatus,
  predictionTime,
  type PredictionMarketAccount,
} from "../lib/prediction";
import {
  accountExplorerUrl,
  getOutcomiaAccounts,
  getOutcomiaReadProgram,
  type MarketMetadataAccount,
} from "../lib/outcomia";

type Record = {
  address: PublicKey;
  market: PredictionMarketAccount;
  metadata: MarketMetadataAccount | null;
};

/** Public discovery and account inspection; RPC failure never becomes an empty book. */
const marketListQuery = createOptionalQuery();

/** Every prediction market with its metadata from the indexer's joined
 * query, page by page; restarts if the index moves between pages. */
async function indexedMarketList(): Promise<
  {
    publicKey: PublicKey;
    account: PredictionMarketAccount;
    metadata: MarketMetadataAccount | null;
  }[]
> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const out: Awaited<ReturnType<typeof indexedMarketList>> = [];
    let after: string | null = null;
    let revision: string | null = null;
    let moved = false;
    for (let page = 0; page < 100; page++) {
      const result = await getMarketsWithMetadata("PredictionMarket", after);
      revision ??= result.sync.revision;
      if (result.sync.revision !== revision) {
        moved = true;
        break;
      }
      for (const node of result.nodes)
        out.push({
          publicKey: new PublicKey(node.market.address),
          account: fromIndexed<PredictionMarketAccount>(
            "PredictionMarket",
            node.market,
          ),
          metadata: node.metadata
            ? fromIndexed<MarketMetadataAccount>(
                "MarketMetadata",
                node.metadata,
              )
            : null,
        });
      if (!result.hasNextPage) return out;
      if (!result.endCursor || result.endCursor === after)
        throw new Error("Indexed pagination did not advance");
      after = result.endCursor;
    }
    if (!moved) throw new Error("Indexed market list limit exceeded");
  }
  throw new Error("Indexed market list kept changing");
}

/** The server's market list as list rows, or null when it is missing or
 * fails any check (the client then reads markets as before). */
function decodeServerSnapshot(
  snapshot: MarketSnapshot | null,
  program: ReturnType<typeof getOutcomiaReadProgram>,
): Record[] | null {
  return decodeSnapshot(snapshot, {
    toKey: (value) => new PublicKey(value),
    decodeMarket: (data) =>
      program.coder.accounts.decode<PredictionMarketAccount>(
        "predictionMarket",
        data,
      ),
    decodeMetadata: (data) =>
      program.coder.accounts.decode<MarketMetadataAccount>(
        "marketMetadata",
        data,
      ),
    isPublic: (key, market) => isPublicPredictionMarket(key, market.marketId),
  });
}

/** The list's recent row for `address`, as a one-row list, or an empty list. */
function cachedRow(address: string | undefined): Record[] {
  if (!address) return [];
  const row = recentMarket<Record>(address);
  return row ? [row] : [];
}

export function PredictionMarkets({
  address,
  initialSnapshot = null,
}: {
  address?: string;
  /** The market list read on the server; null when it wasn't available. */
  initialSnapshot?: MarketSnapshot | null;
}) {
  const { t } = useI18n();

  const { connection } = useConnection();
  const { role, loading: roleLoading } = useProtocolRole();
  const program = useMemo(
    () => getOutcomiaReadProgram(connection),
    [connection],
  );
  // The list page starts from the server's snapshot when there is one; it is
  // decoded and checked like a live read, and refreshed in the background.
  const [seeded] = useState<Record[] | null>(() =>
    address ? null : decodeServerSnapshot(initialSnapshot, program),
  );
  // A market opened from the list starts from the row the list just loaded,
  // so its header shows at once; the fresh read below replaces it.
  const [records, setRecords] = useState<Record[]>(
    () => seeded ?? cachedRow(address),
  );
  // GameDay live markets: the list leaves them out unless asked for.
  const [gamedayMarkets, setGamedayMarkets] = useState<ReadonlySet<string>>(
    () => new Set(address ? [] : snapshotLiveMarkets(initialSnapshot)),
  );
  const [loading, setLoading] = useState(!seeded);
  const [error, setError] = useState<string | null>(null);
  const [refresh, setRefresh] = useState(0);
  /** YES's order-book chance from the trade panel, for the chart. */
  const [bookQuote, setBookQuote] = useState<number | null>(null);
  // The filters live in the address, so Back and shared links keep them.
  const [filters, setFilters] = useState<Filters>(DEFAULT_FILTERS);
  const [now, setNow] = useState(() => Date.now() / 1000);
  useEffect(() => {
    if (address) return;
    const read = () => setFilters(readFilters(window.location.search));
    read();
    window.addEventListener("popstate", read);
    const timer = setInterval(() => setNow(Date.now() / 1000), 30_000);
    return () => {
      window.removeEventListener("popstate", read);
      clearInterval(timer);
    };
  }, [address]);
  const changeFilters = (next: Filters) => {
    setFilters(next);
    const { pathname, search, hash } = window.location;
    window.history.replaceState(
      window.history.state,
      "",
      pathname + writeFilters(search, next) + hash,
    );
  };
  const { kind } = filters;
  const multi = useMultiOutcomeMarkets(!address);
  /** Set when the requested address is a club market, which has its own page. */
  const [clubHref, setClubHref] = useState<string | null>(null);
  const lastConnection = useRef(connection);
  // Live updates refresh in the background: no loading state, and no
  // re-render when nothing changed. A market page listens to its market only.
  // A server snapshot is already on screen, so the first read is quiet too.
  const background = useRef(seeded !== null);
  const shown = useRef(seeded ? JSON.stringify(seeded) : "");
  useEffect(() => {
    if (seeded) rememberMarkets(seeded);
  }, [seeded]);
  useIndexerUpdates(
    () => {
      background.current = true;
      setRefresh((v) => v + 1);
    },
    address ? [address] : undefined,
  );

  useEffect(() => {
    let canceled = false;
    const quiet = background.current;
    background.current = false;
    const networkChanged = lastConnection.current !== connection;
    lastConnection.current = connection;
    if (!quiet || networkChanged) {
      setLoading(true);
      setError(null);
      shown.current = "";
      // Keep the current detail mounted during refresh so forms and confirmations survive.
      if (networkChanged) forgetMarkets();
      setRecords((current) => {
        if (networkChanged) return [];
        const kept = current.filter(
          (row) => row.address.toBase58() === address,
        );
        return kept.length ? kept : cachedRow(address);
      });
    }
    async function load() {
      if (!quiet) setClubHref(null);
      try {
        const accounts = getOutcomiaAccounts(program);
        let markets: Array<{
          publicKey: PublicKey;
          account: PredictionMarketAccount;
        }>;
        // Metadata already joined by the indexer, when it served the list.
        let joined: (MarketMetadataAccount | null)[] | null = null;
        // Read next to the list; on failure the last known set stays.
        let gamedayRead: Promise<string[] | null> = Promise.resolve(null);
        if (address) {
          const key = new PublicKey(address);
          const account = await accounts.predictionMarket.fetchNullable(key);
          if (!account)
            throw new Error("Prediction market was not found on this network");
          if (isClubPredictionMarket(key, account.marketId)) {
            // Club markets trade only through club instructions.
            const binding = await clubAccounts(
              program,
            ).clubMarket.fetchNullable(clubMarketPda(key));
            if (!binding) throw new Error("Club market binding is missing");
            if (!canceled) {
              setClubHref(clubMarketHref(binding.club, key));
              setRecords([]);
            }
            return;
          }
          markets = [{ publicKey: key, account }];
        } else {
          gamedayRead = allLiveMarkets(program).catch(() => null);
          // One joined indexed query when the indexer serves it; otherwise
          // the market scan here and one batched metadata read below.
          const listed = usesIndexer(program)
            ? await marketListQuery(
                () => indexedMarketList(),
                async () => null,
              )
            : null;
          const all = listed
            ? listed.map(({ publicKey, account }) => ({ publicKey, account }))
            : await accounts.predictionMarket.all();
          // Club markets share this account type; never list them publicly.
          const visible = all
            .map((entry, index) => ({ entry, index }))
            .filter(({ entry }) =>
              isPublicPredictionMarket(entry.publicKey, entry.account.marketId),
            );
          markets = visible.map(({ entry }) => entry);
          if (listed) joined = visible.map(({ index }) => listed[index].metadata);
        }
        // Every market's metadata in one batched read (100 keys per call),
        // not one paced read per market. Detail subpanels load their own
        // books only when needed.
        const labels =
          joined ??
          (await fetchDecodedMany(
            (keys) => accountInfos(connection, keys),
            (data) =>
              program.coder.accounts.decode<MarketMetadataAccount>(
                "marketMetadata",
                data,
              ),
            program.programId,
            markets.map(({ account }) => account.metadata),
          ));
        const rows = markets.map(({ publicKey, account }, index) => {
          const metadata = labels[index];
          if (metadata && !metadata.market.equals(publicKey))
            throw new Error("Metadata belongs to a different market");
          return {
            address: publicKey,
            market: account,
            metadata,
          };
        });
        rows.sort((a, b) =>
          a.address.toBase58().localeCompare(b.address.toBase58()),
        );
        if (!address) rememberMarkets(rows);
        const gameday = await gamedayRead;
        if (!canceled && gameday)
          setGamedayMarkets((current) =>
            gameday.length === current.size &&
            gameday.every((key) => current.has(key))
              ? current
              : new Set(gameday),
          );
        // BN and PublicKey serialize to stable strings, so equal JSON means
        // equal accounts: skip the state update and its re-render.
        const signature = JSON.stringify(rows);
        if (!canceled && signature !== shown.current) {
          shown.current = signature;
          setRecords(rows);
        }
        if (!canceled) setError(null);
      } catch (cause) {
        if (!canceled)
          setError(
            cause instanceof Error
              ? cause.message
              : "Unable to load prediction markets",
          );
      } finally {
        if (!canceled) setLoading(false);
      }
    }
    void load();
    return () => {
      canceled = true;
    };
  }, [program, connection, address, refresh]);

  const isAdmin = !roleLoading && (role === "admin" || role === "super-admin");
  /** Binary and multi-outcome markets in one list. */
  const items = [
    ...records
      .filter(
        (row) =>
          address ||
          visibleMarket(row.address.toBase58(), row.metadata?.displayName),
      )
      .map((binary) => ({
        kind: "binary" as const,
        status: predictionStatus(binary.market),
        close: binary.market.closeTs.toNumber(),
        name: binary.metadata?.displayName ?? binary.address.toBase58(),
        text: `${binary.metadata?.displayName ?? ""} ${binary.address.toBase58()}`,
        topic: topicOf(binary.metadata?.displayName ?? ""),
        token: binary.market.collateralMint.toBase58(),
        gameday: gamedayMarkets.has(binary.address.toBase58()),
        // Yes and no are minted in pairs; after a payout one side remains.
        contracts: Math.max(
          Number(binary.market.yesSupply.toString()),
          Number(binary.market.noSupply.toString()),
        ),
        binary,
      })),
    ...(address ? [] : multi.rows).map((row) => ({
      kind: "multi" as const,
      status: statusOf(row.market),
      close: row.market.terms.closeTs.toNumber(),
      name: row.name,
      text: [row.name, row.address, ...row.market.terms.outcomeLabels].join(
        " ",
      ),
      topic: topicOf(row.name),
      token: row.market.collateralMint.toBase58(),
      contracts: Math.max(
        ...row.market.supplies.map((n) => Number(n.toString())),
      ),
      multi: row,
    })),
  ];
  const result = filterMarkets(items, filters, now);
  // One name per payment token, from the first market that pays in it.
  const tokenNames = new Map<string, string>();
  for (const i of items)
    if (!tokenNames.has(i.token))
      tokenNames.set(
        i.token,
        tokenLabel(
          i.token,
          i.kind === "binary"
            ? i.binary.metadata?.quoteSymbol
            : i.multi.symbol,
        ),
      );
  const listed = address
    ? items.filter(
        (i) => i.kind === "binary" && i.binary.address.toBase58() === address,
      )
    : result.list;
  const listLoading =
    (kind !== "multi" && loading && records.length === 0) ||
    (kind !== "binary" && multi.loading && multi.rows.length === 0);
  // 12 fills the card grid evenly at 1, 2 and 3 columns.
  const paged = usePage(listed, JSON.stringify(filters), 12);
  const renderBinary = ({ address: key, market, metadata }: Record) => {
    const status = predictionStatus(market);
    const ended =
      status === "open" &&
      stageOf({ status, close: market.closeTs.toNumber() }, now) === "expired";
    const decimals = market.payoutPerContract.toString().length - 1;
    const fields = [
      ["Collateral mint", market.collateralMint.toBase58()],
      ["Collateral vault", market.collateralVault.toBase58()],
      ["Creator", market.authority.toBase58()],
      ["Primary resolver", market.resolver.toBase58()],
      ["Trading close", predictionTime(market.closeTs)],
      [
        "Earliest proposal",
        predictionTime(market.earliestResolutionTs ?? market.closeTs),
      ],
      ["Review delay", `${market.resolutionDelaySeconds.toString()} seconds`],
      [
        "Fallback resolver",
        market.fallback?.resolver.toBase58() ?? "Not configured",
      ],
      [
        "Fallback activation",
        predictionTime(market.fallback?.availableTs ?? null),
      ],
      [
        "Fallback deadline",
        predictionTime(market.fallback?.deadlineTs ?? null),
      ],
      [
        "Winning payout",
        `1 ${metadata?.quoteSymbol ?? "collateral token"} per contract`,
      ],
      ["Question SHA-256", Buffer.from(market.questionHash).toString("hex")],
      ["Rules SHA-256", Buffer.from(market.rulesHash).toString("hex")],
      ["Rules reference", market.rulesUri],
    ];
    if (address)
      return (
        <PredictionDetailLayout
          key={`${connection.rpcEndpoint}:${key}`}
          market={market}
          metadata={metadata}
          loading={loading}
          onRefresh={() => setRefresh((v) => v + 1)}
          trade={(tradingOpen) => (
            <>
              <PredictionChart
                market={key.toBase58()}
                engine={
                  SHARED_BALANCES_ENABLED ? "SHARED_BINARY" : "LEGACY_BINARY"
                }
                priceDecimals={decimals}
                outcomes={["YES", "NO"]}
                binary
                quotes={[bookQuote]}
              />
              <SharedMarket
                market={key}
                kind="prediction"
                refreshKey={refresh}
                view="trade"
                onBookChance={setBookQuote}
                onChanged={() => setRefresh((v) => v + 1)}
                entryDisabled={loading || !!error}
                tradingOpen={tradingOpen}
                authority={market.authority}
                quoteMint={market.collateralMint}
                quoteDecimals={decimals}
                quoteSymbol={metadata?.quoteSymbol ?? "collateral"}
              />
            </>
          )}
          position={
            <>
              <SharedMarket
                market={key}
                kind="prediction"
                refreshKey={refresh}
                view="orders"
                binaryMarket={market}
                browserPosition={
                  <PredictionSettlement
                    view="position"
                    address={key}
                    market={market}
                    symbol={metadata?.quoteSymbol ?? "collateral"}
                    onChanged={() => setRefresh((v) => v + 1)}
                  />
                }
                onChanged={() => setRefresh((v) => v + 1)}
                tradingOpen={false}
                authority={market.authority}
                quoteMint={market.collateralMint}
                quoteDecimals={decimals}
                quoteSymbol={metadata?.quoteSymbol ?? "collateral"}
              />
              <LegacyRecovery title="Older deposits and orders">
                <PredictionBook
                  program={program}
                  market={key}
                  decimals={decimals}
                  symbol={metadata?.quoteSymbol ?? "collateral"}
                  revision={String(refresh)}
                />
                <PredictionPositionPanel
                  market={key}
                  collateralMint={market.collateralMint}
                  collateralVault={market.collateralVault}
                  status={status}
                  payoutPerContract={market.payoutPerContract}
                  collateralSymbol={metadata?.quoteSymbol ?? "Collateral"}
                  onOrderPlaced={() => {
                    setRefresh((v) => v + 1);
                  }}
                />
              </LegacyRecovery>
            </>
          }
          rules={
            <>
              <PredictionSettlement
                view="resolution"
                address={key}
                market={market}
                symbol={metadata?.quoteSymbol ?? "collateral"}
                onChanged={() => setRefresh((v) => v + 1)}
              />
              <details className="admin-card prediction-rules">
                <summary>
                  {t("Technical details & on-chain references")}
                </summary>
                <dl className="market-metadata prediction-terms">
                  {fields.map(([label, value]) => (
                    <div key={label}>
                      <dt>{t(label ?? "")}</dt>
                      <dd>{value}</dd>
                    </div>
                  ))}
                </dl>
                <a
                  href={accountExplorerUrl(key)}
                  target="_blank"
                  rel="noreferrer"
                >
                  {t("View market on Explorer ↗")}
                </a>
              </details>
            </>
          }
          traders={
            <MarketTraders
              market={key.toBase58()}
              decimals={decimals}
              symbol={metadata?.quoteSymbol ?? "collateral"}
              result={marketResult(
                market.finalOutcome,
                market.proposal?.outcome,
                ["YES", "NO"],
                BigInt(market.payoutPerContract.toString()),
              )}
            />
          }
          manage={
            <>
              <PredictionLifecycle
                address={key}
                market={market}
                onOpened={(updated) =>
                  setRecords((current) =>
                    current.map((row) =>
                      row.address.equals(key)
                        ? { ...row, market: updated }
                        : row,
                    ),
                  )
                }
              />
              <PredictionSettlement
                view="manage"
                address={key}
                market={market}
                symbol={metadata?.quoteSymbol ?? "collateral"}
                onChanged={() => setRefresh((v) => v + 1)}
              />
            </>
          }
        />
      );
    return (
      <MarketCard
        key={key.toBase58()}
        kind="binary"
        href={`/predictions/${key.toBase58()}`}
        title={metadata?.displayName ?? key.toBase58()}
        status={ended ? "expired" : status}
        statusText={t(ended ? "Expired" : status)}
        closeTs={market.closeTs.toNumber()}
        now={now}
        result={
          <MarketResult
            final={market.finalOutcome}
            proposed={market.proposal?.outcome}
          />
        }
        live={
          <PriceTicker
            name={metadata?.displayName}
            rulesUri={market.rulesUri}
            rulesHash={market.rulesHash}
          />
        }
        facts={[
          {
            label: t("Contracts"),
            value: readableAmount(
              largestAmount([market.yesSupply, market.noSupply]),
              0,
            ),
          },
          {
            label: t("Open orders"),
            value: readableAmount(market.openOrderCount, 0),
          },
          {
            label: t("Collateral"),
            value: (
              <TokenSymbol
                symbol={metadata?.quoteSymbol ?? market.collateralMint.toBase58()}
              />
            ),
          },
        ]}
        account={{ href: accountExplorerUrl(key), address: key.toBase58() }}
      />
    );
  };
  return (
    <div className="app-shell">
      <AppHeader />
      <main
        className={
          address ? "route-shell prediction-detail-route" : "route-shell"
        }
      >
        {address && (
          <Link className="text-button" href="/predictions">
            {t("← Prediction markets")}
          </Link>
        )}
        {clubHref && (
          <div className="ui-empty club-redirect">
            <p>{t("This market belongs to a club.")}</p>
            <Link className="ui-btn ui-btn-primary" href={clubHref}>
              {t("Open in club →")}
            </Link>
          </div>
        )}
        {!address && (
          <div className="route-heading prediction-hero">
            <h1>{t("Prediction markets")}</h1>

            <p className="prediction-release-note">
              {PREDICTION_RESOLUTION_ENABLED
                ? t(
                    "Devnet test markets · Outcome payouts follow each market’s published rules and final resolution.",
                  )
                : t(
                    "Prediction trading is deployed on devnet. Resolution and claims require the next program upgrade.",
                  )}
            </p>
          </div>
        )}
        {!address && (
          <div className="prediction-help-row">
            <PredictionGuide />
          </div>
        )}
        {!address && (
          <div className="market-list-heading" id="market-list">
            <h2>{t("On-chain markets")}</h2>
            <div className="admin-actions">
              {isAdmin && (
                <Link className="admin-action-button" href="/markets/new">
                  {t("Create market")}
                </Link>
              )}
              <button
                className="text-button"
                type="button"
                disabled={loading}
                onClick={() => setRefresh((value) => value + 1)}
              >
                {t("Refresh")}
              </button>
            </div>
          </div>
        )}
        {!address && (
          <MarketFilters
            filters={filters}
            stages={result.stages}
            kinds={result.kinds}
            topics={result.topics}
            gameday={result.gameday}
            tokens={result.tokens.map(([token, count]) => [
              token,
              count,
              tokenNames.get(token) ?? tokenLabel(token),
            ])}
            onChange={changeFilters}
          />
        )}
        {listLoading && (
          <div className="access-card">{t("Loading prediction markets…")}</div>
        )}
        {error && kind !== "multi" && (
          <div className="access-card access-denied" role="alert">
            {t(error ?? "")}
          </div>
        )}
        {multi.error && !address && kind !== "binary" && (
          <div className="access-card access-denied" role="alert">
            {multi.error}
          </div>
        )}
        {!loading && !error && !clubHref && records.length === 0 && address && (
          <div className="access-card">
            {t("No prediction markets exist on this network yet.")}
          </div>
        )}
        {!address && !listLoading && !error && listed.length === 0 && (
          <div className="access-card">
            {t("No markets match these filters.")}
          </div>
        )}
        <section
          className={address ? "prediction-detail-grid" : "markets-grid market-card-grid"}
          aria-live="polite"
        >
          {paged.slice.map((item) =>
            item.kind === "multi" ? (
              <MultiOutcomeCard
                key={item.multi.address}
                row={item.multi}
                now={now}
              />
            ) : (
              renderBinary(item.binary)
            ),
          )}
        </section>
        {!address && (
          <Pagination
            page={paged.page}
            pages={paged.pages}
            total={paged.total}
            size={paged.size}
            onPage={paged.setPage}
            targetId="market-list"
          />
        )}
      </main>
    </div>
  );
}
