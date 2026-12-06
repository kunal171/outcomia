"use client";
import Link from "next/link";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { AppHeader } from "../app-header";
import { useNetworkWallet } from "../network-wallet-provider";
import { NetworkHeader } from "../network-workspace";
import { useI18n } from "../preferences-provider";
import { formatAtoms, tokenLabel } from "../social/social-ui";
import { INDEXER_ENABLED } from "../../lib/graphql/client";
import {
  TRENDING_WINDOWS,
  trendingReason,
  type TrendingReason,
  type TrendingResponse,
  type TrendingRow,
  type TrendingWindow,
} from "../../lib/trending";

/** How often the open page asks for a fresh list. The server recomputes at
 * most once a minute, so this mostly picks up a newer cached copy. */
const REFRESH_MS = 30_000;
const PODIUM = 3;

const REASONS: Record<TrendingReason, string> = {
  moving: "Moving fast",
  crowd: "Crowd favourite",
  watched: "Most watched",
  volume: "Biggest volume",
};

function reducedMotion() {
  return (
    typeof window !== "undefined" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

/** Token label without the deployment prefix test tokens carry. */
function symbolOf(row: TrendingRow) {
  return tokenLabel(row.mint, row.symbol).replace(/^outcomia-/, "");
}

function marketHref(row: TrendingRow) {
  return row.kind === "MULTI"
    ? `/predictions/multi/${row.market}`
    : `/predictions/${row.market}`;
}

/** The list for one range, refreshed while the tab is visible. A failed
 * refresh keeps the rows already on screen. */
function useTrending(range: TrendingWindow) {
  const [state, setState] = useState<{
    range: TrendingWindow;
    data: TrendingResponse | null;
    previous: TrendingResponse | null;
    error: boolean;
    fetchedAt: number;
  }>({ range, data: null, previous: null, error: false, fetchedAt: 0 });
  useEffect(() => {
    let stopped = false;
    let controller: AbortController | null = null;
    async function load() {
      if (document.visibilityState === "hidden") return;
      controller?.abort();
      controller = new AbortController();
      try {
        const response = await fetch(`/api/trending?window=${range}`, {
          signal: controller.signal,
        });
        if (!response.ok) throw new Error(String(response.status));
        const data = (await response.json()) as TrendingResponse;
        if (stopped) return;
        setState((s) => ({
          range,
          data,
          previous:
            s.range === range && s.data?.updatedAt !== data.updatedAt
              ? s.data
              : s.range === range
                ? s.previous
                : null,
          error: false,
          fetchedAt: Date.now(),
        }));
      } catch {
        if (stopped || controller?.signal.aborted) return;
        setState((s) =>
          s.range === range
            ? { ...s, error: true, fetchedAt: Date.now() }
            : { range, data: null, previous: null, error: true, fetchedAt: 0 },
        );
      }
    }
    void load();
    const timer = setInterval(load, REFRESH_MS);
    const onVisible = () => {
      if (document.visibilityState === "visible") void load();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      stopped = true;
      controller?.abort();
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [range]);
  return state.range === range
    ? state
    : { ...state, data: null, previous: null, error: false, fetchedAt: 0 };
}

/** Counts from where the number was (0 the first time) to `target`. */
function useTween(target: number, ms = 1100) {
  const [shown, setShown] = useState(0);
  const from = useRef(0);
  useEffect(() => {
    if (reducedMotion()) {
      from.current = target;
      setShown(target);
      return;
    }
    const start = from.current;
    const began = performance.now();
    let frame = 0;
    const tick = (now: number) => {
      const p = Math.min(1, (now - began) / ms);
      const value = start + (target - start) * (1 - (1 - p) ** 3);
      from.current = value;
      setShown(value);
      if (p < 1) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [target, ms]);
  return shown;
}

/** Slides list rows from their old place to the new one when ranks change. */
function useFlip(order: string) {
  const nodes = useRef(new Map<string, HTMLElement>());
  const tops = useRef(new Map<string, number>());
  useLayoutEffect(() => {
    const next = new Map<string, number>();
    const still = reducedMotion();
    nodes.current.forEach((node, key) => {
      const top = node.offsetTop;
      next.set(key, top);
      const before = tops.current.get(key);
      if (!still && before !== undefined && before !== top)
        node.animate(
          [
            { transform: `translateY(${before - top}px)` },
            { transform: "none" },
          ],
          { duration: 650, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" },
        );
    });
    tops.current = next;
  }, [order]);
  return (key: string) => (node: HTMLElement | null) => {
    if (node) nodes.current.set(key, node);
    else nodes.current.delete(key);
  };
}

function Percent({ value }: { value: number }) {
  const shown = useTween(value * 100);
  return <>{Math.round(shown)}%</>;
}

function Change({ value }: { value: number | null }) {
  const { t } = useI18n();
  if (value === null) return null;
  const rounded = Math.round(value * 10) / 10;
  const direction = rounded > 0 ? "up" : rounded < 0 ? "down" : "flat";
  const text = `${rounded > 0 ? "+" : ""}${rounded.toFixed(1)}`;
  return (
    <span className={`tr-change tr-change-${direction}`}>
      <span aria-hidden="true">
        {direction === "up" ? "▲" : direction === "down" ? "▼" : "•"}
      </span>
      {t("{value0} pts", { value0: text })}
    </span>
  );
}

/** Rank movement since the list before this one. */
function Movement({
  rank,
  before,
  known,
}: {
  rank: number;
  before: number | undefined;
  known: boolean;
}) {
  const { t } = useI18n();
  if (!known) return null;
  if (before === undefined)
    return <span className="tr-move tr-move-new">{t("New")}</span>;
  const delta = before - rank;
  if (!delta) return null;
  return (
    <span
      className={`tr-move ${delta > 0 ? "tr-move-up" : "tr-move-down"}`}
      aria-label={
        delta > 0
          ? t("Up {value0} places", { value0: delta })
          : t("Down {value0} places", { value0: -delta })
      }
    >
      {delta > 0 ? "▲" : "▼"}
      {Math.abs(delta)}
    </span>
  );
}

function Spark({
  values,
  width,
  height,
  label,
}: {
  values: number[];
  width: number;
  height: number;
  label: string;
}) {
  if (values.length < 2)
    return <span className="tr-spark tr-spark-empty" aria-hidden="true" />;
  const lo = Math.max(0, Math.min(...values) - 0.03);
  const hi = Math.min(1, Math.max(...values) + 0.03);
  const range = hi - lo || 1;
  const points = values.map((v, i) => [
    (i / (values.length - 1)) * width,
    height - 2 - ((v - lo) / range) * (height - 4),
  ]);
  const line = points
    .map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`)
    .join(" ");
  const [lastX, lastY] = points.at(-1)!;
  const rising = values.at(-1)! >= values[0];
  return (
    <svg
      className={`tr-spark ${rising ? "tr-spark-up" : "tr-spark-down"}`}
      viewBox={`0 0 ${width} ${height}`}
      width={width}
      height={height}
      role="img"
      aria-label={label}
    >
      <path
        className="tr-spark-area"
        d={`${line} L${width} ${height} L0 ${height} Z`}
      />
      <path className="tr-spark-line" d={line} pathLength={1} />
      <circle className="tr-spark-dot" cx={lastX} cy={lastY} r={2.6} />
    </svg>
  );
}

function Heat({ value }: { value: number }) {
  const { t } = useI18n();
  return (
    <span
      className="tr-heat"
      role="meter"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={value}
      aria-label={t("Heat")}
    >
      <span style={{ transform: `scaleX(${value / 100})` }} />
    </span>
  );
}

function Stats({ row }: { row: TrendingRow }) {
  const { t } = useI18n();
  return (
    <dl className="tr-stats">
      <div>
        <dt>{t("Volume")}</dt>
        <dd>
          {formatAtoms(row.volume, row.decimals, 0)}{" "}
          <small>{symbolOf(row)}</small>
        </dd>
      </div>
      <div>
        <dt>{t("Traders")}</dt>
        <dd>{row.traders}</dd>
      </div>
      <div>
        <dt>{t("Trades")}</dt>
        <dd>{row.trades}</dd>
      </div>
      <div>
        <dt>{t("Views")}</dt>
        <dd>{row.views}</dd>
      </div>
    </dl>
  );
}

function Price({ row }: { row: TrendingRow }) {
  const { t } = useI18n();
  if (row.kind === "MULTI")
    return <span className="tr-kind tr-kind-multi">{t("Multi-outcome")}</span>;
  if (row.price === null) return <span className="tr-price-none">—</span>;
  return (
    <span className="tr-price">
      <strong>
        <Percent value={row.price} />
      </strong>
      <small>{t("YES chance")}</small>
    </span>
  );
}

function PodiumCard({
  row,
  reason,
  before,
  known,
  range,
}: {
  row: TrendingRow;
  reason: TrendingReason | null;
  before: number | undefined;
  known: boolean;
  range: TrendingWindow;
}) {
  const { t } = useI18n();
  const title = row.title || t("Untitled market");
  return (
    <li
      className={`tr-card tr-card-${row.rank}`}
      style={{ "--i": row.rank - 1 } as CSSProperties}
    >
      <Link href={marketHref(row)} className="tr-card-link">
        <div className="tr-card-top">
          <span
            className="tr-rank"
            aria-label={t("Rank {value0}", { value0: row.rank })}
          >
            {row.rank}
          </span>
          <Movement rank={row.rank} before={before} known={known} />
          {reason && <span className="tr-reason">{t(REASONS[reason])}</span>}
          <span className="tr-flame" aria-hidden="true">
            <FlameIcon />
            {row.heat}
          </span>
        </div>
        <h2 className="tr-card-title">{title}</h2>
        <div className="tr-card-price">
          <Price row={row} />
          <Change value={row.change} />
        </div>
        <Spark
          key={`${row.market}:${range}`}
          values={row.spark}
          width={320}
          height={72}
          label={t("YES chance over the period")}
        />
        <Heat value={row.heat} />
        <Stats row={row} />
      </Link>
    </li>
  );
}

function ListRow({
  row,
  reason,
  before,
  known,
  range,
  flip,
}: {
  row: TrendingRow;
  reason: TrendingReason | null;
  before: number | undefined;
  known: boolean;
  range: TrendingWindow;
  flip: (node: HTMLElement | null) => void;
}) {
  const { t } = useI18n();
  return (
    <li
      ref={flip}
      className="tr-row"
      style={{ "--i": row.rank - 1 } as CSSProperties}
    >
      <Link href={marketHref(row)} className="tr-row-link">
        <span className="tr-row-rank">
          {row.rank}
          <Movement rank={row.rank} before={before} known={known} />
        </span>
        <span className="tr-row-main">
          <strong>{row.title || t("Untitled market")}</strong>
          <span className="tr-row-meta">
            {reason && <span className="tr-reason">{t(REASONS[reason])}</span>}
            <span>
              {formatAtoms(row.volume, row.decimals, 0)} {symbolOf(row)}
            </span>
            <span>{t("{value0} traders", { value0: row.traders })}</span>
          </span>
        </span>
        <Spark
          key={`${row.market}:${range}`}
          values={row.spark}
          width={110}
          height={34}
          label={t("YES chance over the period")}
        />
        <span className="tr-row-price">
          <Price row={row} />
          <Change value={row.change} />
        </span>
        <Heat value={row.heat} />
      </Link>
    </li>
  );
}

function FlameIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true">
      <path
        fill="currentColor"
        d="M12 22a7 7 0 0 0 7-7c0-4.4-3.3-7-4.6-11.4a.6.6 0 0 0-1-.2C11.5 5.4 10.6 7.5 10.5 9.6 9.6 8.8 9 7.8 8.8 6.8a.6.6 0 0 0-1-.3C6.1 8.4 5 11.4 5 15a7 7 0 0 0 7 7Z"
      />
    </svg>
  );
}

function Updated({ at }: { at: number }) {
  const { t } = useI18n();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  if (!at) return null;
  const seconds = Math.max(0, Math.round((now - at) / 1000));
  return (
    <span className="tr-updated">
      <span
        key={at}
        className="tr-refresh"
        style={{ animationDuration: `${REFRESH_MS}ms` }}
        aria-hidden="true"
      />
      {seconds < 5
        ? t("Updated just now")
        : t("Updated {value0}s ago", { value0: seconds })}
    </span>
  );
}

function Skeleton() {
  return (
    <div className="tr-skeleton" aria-hidden="true">
      <div className="tr-podium">
        {[0, 1, 2].map((i) => (
          <div key={i} className="tr-card tr-ghost" />
        ))}
      </div>
      {[0, 1, 2, 3].map((i) => (
        <div key={i} className="tr-row tr-ghost" />
      ))}
    </div>
  );
}

/** Anyone may read Trending; with a Solana wallet it sits inside the app. */
export function TrendingPage() {
  const { chain } = useNetworkWallet();
  if (chain === "solana")
    return (
      <div className="app-shell">
        <AppHeader />
        <main className="route-shell trending-page">
          <Content />
        </main>
      </div>
    );
  return (
    <div className="ui-standalone gd-standalone">
      <div className="entry-shell">
        <NetworkHeader />
        <main className="trending-page">
          <Content />
        </main>
      </div>
    </div>
  );
}

function Content() {
  const { t } = useI18n();
  const [range, setRange] = useState<TrendingWindow>("24h");
  const { data, previous, error, fetchedAt } = useTrending(range);
  const rows = data?.rows ?? [];
  const before = new Map(previous?.rows.map((r) => [r.market, r.rank]) ?? []);
  const known = !!previous;
  const flip = useFlip(rows.map((r) => r.market).join("|"));
  const podium = rows.slice(0, PODIUM);
  const rest = rows.slice(PODIUM);
  return (
    <>
      <div className="route-heading tr-heading">
        <p className="eyebrow tr-live">
          <span className="tr-live-dot" aria-hidden="true" />
          {t("Live")}
        </p>
        <h1>{t("Trending")}</h1>
        <p>
          {t(
            "The markets people are trading and watching right now, ranked by volume, traders, trades and page views.",
          )}
        </p>
        <Link
          className="help-trigger tr-help"
          href="/guide/find-markets#trending"
        >
          <span aria-hidden="true">?</span>
          {t("How Trending works")}
        </Link>
      </div>
      {!INDEXER_ENABLED ? (
        <div className="access-card">
          <h2>
            {t("Trending needs the indexer, which is off in this deployment.")}
          </h2>
        </div>
      ) : (
        <>
          <div className="tr-controls">
            <div className="lb-chips" role="group" aria-label={t("Period")}>
              {TRENDING_WINDOWS.map((w) => (
                <button
                  key={w}
                  type="button"
                  aria-pressed={range === w}
                  onClick={() => setRange(w)}
                >
                  {t(w)}
                </button>
              ))}
            </div>
            <Updated at={fetchedAt} />
          </div>
          {!data && error ? (
            <p role="alert">
              {t("Trending is unavailable right now. Try again shortly.")}
            </p>
          ) : !data ? (
            <>
              <p className="sr-only" role="status">
                {t("Loading…")}
              </p>
              <Skeleton />
            </>
          ) : !rows.length ? (
            <div className="tr-empty">
              <span className="tr-empty-icon" aria-hidden="true">
                <FlameIcon />
              </span>
              <h2>{t("Nothing is trending yet")}</h2>
              <p>
                {t(
                  "Trade a market or open one, and it shows up here within a minute.",
                )}
              </p>
              <Link className="ui-btn ui-btn-primary" href="/predictions">
                {t("Browse predictions")}
              </Link>
            </div>
          ) : (
            <>
              <ol
                className={`tr-podium tr-podium-${podium.length}`}
                key={`podium:${range}`}
              >
                {podium.map((row) => (
                  <PodiumCard
                    key={row.market}
                    row={row}
                    reason={trendingReason(row, rows)}
                    before={before.get(row.market)}
                    known={known}
                    range={range}
                  />
                ))}
              </ol>
              {rest.length > 0 && (
                <ol
                  className="tr-list"
                  key={`list:${range}`}
                  start={PODIUM + 1}
                >
                  {rest.map((row) => (
                    <ListRow
                      key={row.market}
                      row={row}
                      reason={trendingReason(row, rows)}
                      before={before.get(row.market)}
                      known={known}
                      range={range}
                      flip={flip(row.market)}
                    />
                  ))}
                </ol>
              )}
            </>
          )}
        </>
      )}
    </>
  );
}
