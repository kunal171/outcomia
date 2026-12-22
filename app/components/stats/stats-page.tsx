"use client";
import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { AppHeader } from "../app-header";
import { NetworkHeader, useAppShell } from "../network-workspace";
import { useI18n } from "../preferences-provider";
import { tokenLabel, useCachedPublicData } from "../social/social-ui";
import { INDEXER_ENABLED } from "../../lib/graphql/client";
import { getPlatformStats } from "../../lib/graphql/stats";
import {
  CHART_DAYS,
  dailySeries,
  niceCeiling,
  percent,
  tokens,
  type DayPoint,
  type MintVolume,
  type PlatformStats,
} from "../../lib/platform-stats";

type Metric = "volume" | "trades" | "traders";
const METRICS: { id: Metric; label: string }[] = [
  { id: "volume", label: "Volume" },
  { id: "trades", label: "Trades" },
  { id: "traders", label: "Traders" },
];

function reducedMotion() {
  return (
    typeof window !== "undefined" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

function symbolOf(row: MintVolume) {
  return tokenLabel(row.mint, row.symbol).replace(/^outcomia-/, "");
}

/** True once the element has been on screen, so counters start when seen. */
function useSeen<T extends Element>() {
  const ref = useRef<T>(null);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const node = ref.current;
    if (!node || seen) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) {
          setSeen(true);
          observer.disconnect();
        }
      },
      { threshold: 0.3 },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [seen]);
  return [ref, seen] as const;
}

/** Counts from where the number was (0 at first) to `target` once `active`. */
function useTween(target: number, active: boolean, ms = 1400) {
  const [shown, setShown] = useState(0);
  const from = useRef(0);
  useEffect(() => {
    if (!active) return;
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
      const value = start + (target - start) * (1 - (1 - p) ** 4);
      from.current = value;
      setShown(value);
      if (p < 1) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [target, active, ms]);
  return shown;
}

function useFormat() {
  const { locale } = useI18n();
  return (value: number, fraction = 0) =>
    new Intl.NumberFormat(locale, {
      maximumFractionDigits: fraction,
    }).format(value);
}

function Counter({
  value,
  active,
  fraction = 0,
}: {
  value: number;
  active: boolean;
  fraction?: number;
}) {
  const format = useFormat();
  const shown = useTween(value, active);
  // The final number is announced once; the moving digits are hidden.
  return (
    <>
      <span aria-hidden="true">
        {format(shown >= value ? value : shown, fraction)}
      </span>
      <span className="sr-only">{format(value, fraction)}</span>
    </>
  );
}

function HeroTile({
  label,
  value,
  unit,
  delta,
  index,
  fraction,
  quiet,
}: {
  label: string;
  value: number;
  unit?: string;
  delta: string | null;
  index: number;
  fraction?: number;
  /** Nothing changed in the last day: the delta is shown without colour. */
  quiet?: boolean;
}) {
  const [ref, seen] = useSeen<HTMLDivElement>();
  return (
    <div
      ref={ref}
      className={`st-hero-tile${seen ? " st-seen" : ""}`}
      style={{ "--i": index } as CSSProperties}
    >
      <dt>{label}</dt>
      <dd>
        <strong>
          <Counter value={value} active={seen} fraction={fraction} />
        </strong>
        {unit && <small>{unit}</small>}
      </dd>
      {delta && (
        <dd className={`st-delta${quiet ? " st-delta-zero" : ""}`}>{delta}</dd>
      )}
    </div>
  );
}

function Tile({
  label,
  value,
  note,
  index,
  children,
}: {
  label: string;
  value: number;
  note?: string;
  index: number;
  children?: ReactNode;
}) {
  const [ref, seen] = useSeen<HTMLDivElement>();
  return (
    <div
      ref={ref}
      className={`st-tile${seen ? " st-seen" : ""}`}
      style={{ "--i": index } as CSSProperties}
    >
      <dt>{label}</dt>
      <dd>
        <strong>
          <Counter value={value} active={seen} />
        </strong>
      </dd>
      {note && <dd className="st-note">{note}</dd>}
      {children}
    </div>
  );
}

/** Open and resolved prediction markets as one split bar, labelled. */
function MarketSplit({ stats }: { stats: PlatformStats }) {
  const { t } = useI18n();
  const total = Math.max(1, stats.predictionMarkets);
  const open = (stats.openMarkets / total) * 100;
  const resolved = (stats.resolvedMarkets / total) * 100;
  return (
    <dd className="st-split">
      <span className="st-split-bar" aria-hidden="true">
        <span className="st-split-open" style={{ width: `${open}%` }} />
        <span className="st-split-resolved" style={{ width: `${resolved}%` }} />
      </span>
      <span className="st-split-legend">
        <span>
          <i className="st-split-open" aria-hidden="true" />
          {t("{value0} open", { value0: stats.openMarkets })}
        </span>
        <span>
          <i className="st-split-resolved" aria-hidden="true" />
          {t("{value0} resolved", { value0: stats.resolvedMarkets })}
        </span>
      </span>
    </dd>
  );
}

function ActivityChart({
  stats,
  token,
}: {
  stats: PlatformStats;
  token: MintVolume;
}) {
  const { t, locale } = useI18n();
  const format = useFormat();
  const [metric, setMetric] = useState<Metric>("volume");
  const [hover, setHover] = useState<number | null>(null);
  const [ref, seen] = useSeen<HTMLDivElement>();
  const points = dailySeries(stats.daily, token.mint, token.decimals);
  const values = points.map((p) => p[metric]);
  const top = niceCeiling(Math.max(...values));
  const symbol = symbolOf(token);
  const width = 1000;
  const height = 230;
  const pad = { top: 12, right: 8, bottom: 26, left: 44 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;
  const slot = plotW / points.length;
  const bar = Math.max(4, slot - 2);
  const day = (p: DayPoint) =>
    new Intl.DateTimeFormat(locale, {
      month: "short",
      day: "numeric",
      timeZone: "UTC",
    }).format(p.day * 1000);
  const show = (p: DayPoint, m: Metric = metric) =>
    m === "volume" ? `${format(p.volume, 2)} ${symbol}` : format(p[m]);
  const active = hover === null ? null : points[hover];
  const titles: Record<Metric, string> = {
    volume: t("Daily volume in {value0}", { value0: symbol }),
    trades: t("Daily trades"),
    traders: t("Daily traders"),
  };
  return (
    <section className="st-chart" ref={ref} aria-labelledby="st-chart-title">
      <div className="st-chart-head">
        <h2 id="st-chart-title">{titles[metric]}</h2>
        <div className="lb-chips" role="group" aria-label={t("Measure")}>
          {METRICS.map((m) => (
            <button
              key={m.id}
              type="button"
              aria-pressed={metric === m.id}
              onClick={() => setMetric(m.id)}
            >
              {t(m.label)}
            </button>
          ))}
        </div>
      </div>
      <p className="st-chart-sub">
        {t("Last {value0} days, UTC", { value0: CHART_DAYS })}
      </p>
      <div className="st-plot">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          className={seen ? "st-seen" : undefined}
          role="img"
          aria-label={titles[metric]}
          onMouseLeave={() => setHover(null)}
        >
          {[0, 0.5, 1].map((f) => {
            const y = pad.top + plotH * (1 - f);
            return (
              <g key={f} className="st-grid">
                <line x1={pad.left} x2={width - pad.right} y1={y} y2={y} />
                <text x={pad.left - 8} y={y + 4} textAnchor="end">
                  {format(top * f, top * f < 10 && f > 0 ? 1 : 0)}
                </text>
              </g>
            );
          })}
          {points.map((p, i) => {
            const h = (p[metric] / top) * plotH;
            const x = pad.left + i * slot + (slot - bar) / 2;
            return (
              <g key={`${metric}:${p.day}`}>
                {h > 0 && (
                  <path
                    className={`st-bar${hover === i ? " st-bar-hot" : ""}`}
                    style={{ "--i": i } as CSSProperties}
                    d={roundedTop(x, pad.top + plotH, bar, Math.max(h, 2))}
                  />
                )}
                {/* A full-height target per day, larger than the bar. */}
                <rect
                  className="st-hit"
                  x={pad.left + i * slot}
                  y={pad.top}
                  width={slot}
                  height={plotH}
                  tabIndex={0}
                  aria-label={`${day(p)}: ${show(p)}`}
                  onMouseEnter={() => setHover(i)}
                  onFocus={() => setHover(i)}
                  onBlur={() => setHover(null)}
                />
              </g>
            );
          })}
          {points.map((p, i) =>
            i % 7 === (points.length - 1) % 7 ? (
              <text
                key={p.day}
                className="st-axis"
                x={pad.left + i * slot + slot / 2}
                y={height - 6}
                textAnchor="middle"
              >
                {day(p)}
              </text>
            ) : null,
          )}
        </svg>
        {active && hover !== null && (
          <div
            className="st-tip"
            style={{
              left: `${((pad.left + hover * slot + slot / 2) / width) * 100}%`,
            }}
            role="status"
          >
            <strong>{day(active)}</strong>
            <span>
              {t("Volume")} <b>{show(active, "volume")}</b>
            </span>
            <span>
              {t("Trades")} <b>{format(active.trades)}</b>
            </span>
            <span>
              {t("Traders")} <b>{format(active.traders)}</b>
            </span>
          </div>
        )}
      </div>
      <details className="st-table-toggle">
        <summary>{t("Show as table")}</summary>
        <div className="lb-table-wrap">
          <table className="lb-table">
            <thead>
              <tr>
                <th scope="col">{t("Day")}</th>
                <th scope="col" className="lb-num">
                  {t("Volume")}
                </th>
                <th scope="col" className="lb-num">
                  {t("Trades")}
                </th>
                <th scope="col" className="lb-num">
                  {t("Traders")}
                </th>
              </tr>
            </thead>
            <tbody>
              {points
                .filter((p) => p.trades > 0)
                .reverse()
                .map((p) => (
                  <tr key={p.day}>
                    <td>{day(p)}</td>
                    <td className="lb-num">{show(p, "volume")}</td>
                    <td className="lb-num">{format(p.trades)}</td>
                    <td className="lb-num">{format(p.traders)}</td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      </details>
    </section>
  );
}

/** A bar with 4px rounded top corners, anchored to the baseline. */
function roundedTop(x: number, base: number, w: number, h: number) {
  const r = Math.min(4, w / 2, h);
  const top = base - h;
  return `M${x} ${base}V${top + r}Q${x} ${top} ${x + r} ${top}H${x + w - r}Q${x + w} ${top} ${x + w} ${top + r}V${base}Z`;
}

function Content() {
  const { t, locale } = useI18n();
  const format = useFormat();
  const stats = useCachedPublicData(getPlatformStats, "stats");
  const [mint, setMint] = useState<string | null>(null);
  const data = stats.data?.data;
  const volumes = data?.volume ?? [];
  const token = volumes.find((v) => v.mint === mint) ?? volumes[0] ?? null;
  const since = data?.firstTradeAt
    ? new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format(
        data.firstTradeAt * 1000,
      )
    : null;
  return (
    <>
      <div className="route-heading st-heading">
        {data && <p className="eyebrow st-live">
          {stats.stale && stats.data ? t("Last updated {value0}", {
            value0: new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" })
              .format(stats.data.updatedAt),
          }) : (
            <>
              <span className="st-live-dot" aria-hidden="true" />
              {t("Live on devnet")}
            </>
          )}
        </p>}
        <h1>{t("Platform stats")}</h1>
        <p>
          {t(
            "Every number comes from indexed Solana data. Amounts are per token and never added across tokens.",
          )}
        </p>
      </div>
      {!INDEXER_ENABLED ? (
        <div className="access-card">
          <h2>
            {t("Stats need the indexer, which is off in this deployment.")}
          </h2>
        </div>
      ) : !data && stats.error ? (
        <div>
          <p role="alert">{t("Stats are unavailable right now. Try again shortly.")}</p>
          <button className="ui-btn" type="button" onClick={stats.reload}>{t("Refresh")}</button>
        </div>
      ) : !data ? (
        <>
          <p className="sr-only" role="status">
            {t("Loading…")}
          </p>
          <div className="st-hero st-skeleton" aria-hidden="true">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="st-hero-tile st-ghost" />
            ))}
          </div>
        </>
      ) : (
        <>
          <dl className="st-hero">
            <HeroTile
              index={0}
              label={t("Users")}
              value={data.users}
              quiet={!data.newUsers24h}
              delta={t("+{value0} in 24h", {
                value0: format(data.newUsers24h),
              })}
            />
            <HeroTile
              index={1}
              label={t("Traders")}
              value={data.traders}
              quiet={!data.traders24h}
              delta={t("{value0} active in 24h", {
                value0: format(data.traders24h),
              })}
            />
            <HeroTile
              index={2}
              label={t("Trades")}
              value={data.trades}
              quiet={!data.trades24h}
              delta={t("+{value0} in 24h", { value0: format(data.trades24h) })}
            />
            {token ? (
              <HeroTile
                index={3}
                label={t("Volume")}
                value={tokens(token.volume, token.decimals)}
                unit={symbolOf(token)}
                quiet={token.volume24h === "0"}
                delta={t("+{value0} in 24h", {
                  value0: format(tokens(token.volume24h, token.decimals), 2),
                })}
              />
            ) : (
              <HeroTile index={3} label={t("Volume")} value={0} delta={null} />
            )}
          </dl>
          {token && volumes.length > 1 && (
            <div className="st-token">
              <label className="lb-token">
                <span>{t("Token")}</span>
                <select
                  value={token.mint}
                  onChange={(e) => setMint(e.target.value)}
                >
                  {volumes.map((v) => (
                    <option key={v.mint} value={v.mint}>
                      {symbolOf(v)}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          )}
          {token && <ActivityChart stats={data} token={token} />}
          <dl className="st-tiles">
            <Tile
              index={0}
              label={t("Prediction markets")}
              value={data.predictionMarkets}
            >
              <MarketSplit stats={data} />
            </Tile>
            <Tile
              index={1}
              label={t("Callouts")}
              value={data.callouts}
              note={t("{value0} accepted ({value1}%)", {
                value0: format(data.calloutsAccepted),
                value1: percent(data.calloutsAccepted, data.callouts),
              })}
            />
            <Tile index={2} label={t("Clubs")} value={data.clubs} />
            <Tile
              index={3}
              label={t("Profiles")}
              value={data.profiles}
              note={t("{value0}% of users", {
                value0: percent(data.profiles, data.users),
              })}
            />
            <Tile
              index={4}
              label={t("Spot markets")}
              value={data.spotMarkets}
            />
          </dl>
          {volumes.length > 0 && (
            <section className="st-tokens" aria-labelledby="st-tokens-title">
              <h2 id="st-tokens-title">{t("Volume by token")}</h2>
              <div className="lb-table-wrap">
                <table className="lb-table">
                  <thead>
                    <tr>
                      <th scope="col">{t("Token")}</th>
                      <th scope="col" className="lb-num">
                        {t("All time")}
                      </th>
                      <th scope="col" className="lb-num">
                        {t("24h")}
                      </th>
                      <th scope="col" className="lb-num">
                        {t("Trades")}
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {volumes.map((v) => (
                      <tr key={v.mint}>
                        <td>{symbolOf(v)}</td>
                        <td className="lb-num">
                          {format(tokens(v.volume, v.decimals), 2)}
                        </td>
                        <td className="lb-num">
                          {format(tokens(v.volume24h, v.decimals), 2)}
                        </td>
                        <td className="lb-num">{format(v.trades)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}
          <p className="lb-asof">
            {data.slot && since
              ? t("As of slot {value0}. First trade on {value1}.", {
                  value0: Number(data.slot).toLocaleString(locale),
                  value1: since,
                })
              : t("No trades yet.")}
          </p>
        </>
      )}
    </>
  );
}

/** Anyone may read the stats; with a Solana wallet they sit inside the app. */
export function StatsPage() {
  const inApp = useAppShell();
  if (inApp)
    return (
      <div className="app-shell">
        <AppHeader />
        <main className="route-shell stats-page">
          <Content />
        </main>
      </div>
    );
  return (
    <div className="ui-standalone gd-standalone">
      <div className="entry-shell">
        <NetworkHeader />
        <main className="stats-page">
          <Content />
        </main>
      </div>
    </div>
  );
}
