"use client";
import {
  DEFAULT_FILTERS,
  RANGES,
  SORTS,
  type Filters,
  type MarketKind,
  type StageTab,
  type TopicTab,
  writeFilters,
} from "../lib/market-filter";
import { TOPIC_LABELS } from "../lib/market-categories";
import { useI18n } from "./preferences-provider";

/** Status and type tabs, search, date range and sorting for a market list,
 * and a switch for GameDay live markets, which are left out by default. */
export function MarketFilters({
  filters: f,
  stages,
  kinds,
  topics,
  gameday,
  tokens,
  onChange,
}: {
  filters: Filters;
  stages: (readonly [StageTab, number])[];
  kinds: (readonly [MarketKind, number])[];
  topics: (readonly [TopicTab, number])[];
  /** GameDay live markets that match the other filters. */
  gameday: number;
  /** Payment tokens: mint (or "all"), market count, display name. */
  tokens: [string, number, string][];
  onChange: (filters: Filters) => void;
}) {
  const { t } = useI18n();
  const past = f.stage === "expired" || f.stage === "resolved";
  const stageLabel: Record<StageTab, string> = {
    live: t("Live"),
    expired: t("Expired"),
    resolved: t("Resolved"),
    all: t("All markets"),
  };
  const kindLabel: Record<MarketKind, string> = {
    all: t("All types"),
    binary: t("Binary"),
    multi: t("Multi-outcome"),
  };
  const sortLabel: Record<Filters["sort"], string> = {
    closing: past ? t("Recently closed") : t("Closing soon"),
    latest: t("Latest close date"),
    popular: t("Most popular"),
    name: t("Name A–Z"),
    "name-desc": t("Name Z–A"),
  };
  const rangeLabel: Record<Filters["range"], string> = {
    any: t("Any date"),
    "1": t("Within 24 hours"),
    "7": t("Within 7 days"),
    "30": t("Within 30 days"),
  };
  // In past tabs "Latest close date" repeats "Recently closed".
  const sorts = past ? SORTS.filter((s) => s !== "latest") : SORTS;
  // Key order differs between parsed and default filters, so compare the
  // address form instead.
  const dirty = writeFilters("", f) !== "";
  return (
    <div className="market-filters">
      <div
        className="market-type-filter"
        role="group"
        aria-label={t("Market status")}
      >
        {stages.map(([value, count]) => (
          <button
            key={value}
            type="button"
            aria-pressed={f.stage === value}
            onClick={() =>
              onChange({
                ...f,
                stage: value,
                sort: f.sort === "latest" ? "closing" : f.sort,
              })
            }
          >
            {stageLabel[value]}
            <span className="market-type-count">{count}</span>
          </button>
        ))}
      </div>
      <div className="market-filter-bar">
        <label className="market-filter-search">
          <span>{t("Find a market")}</span>
          <input
            type="search"
            maxLength={100}
            placeholder={t("Search questions or market addresses")}
            value={f.query}
            onChange={(e) => onChange({ ...f, query: e.target.value })}
          />
        </label>
        <label>
          <span>{t("Category")}</span>
          <select
            value={f.topic}
            onChange={(e) =>
              onChange({ ...f, topic: e.target.value as TopicTab })
            }
          >
            {topics.map(([value, count]) => (
              <option
                key={value}
                value={value}
                disabled={count === 0 && value !== f.topic && value !== "all"}
              >
                {`${value === "all" ? t("All categories") : t(TOPIC_LABELS[value])} (${count})`}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span>{t("Market type")}</span>
          <select
            value={f.kind}
            onChange={(e) =>
              onChange({ ...f, kind: e.target.value as MarketKind })
            }
          >
            {kinds.map(([value, count]) => (
              <option key={value} value={value}>
                {`${kindLabel[value]} (${count})`}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span>{t("Pays in")}</span>
          <select
            value={f.token}
            onChange={(e) => onChange({ ...f, token: e.target.value })}
          >
            {tokens.map(([value, count, name]) => (
              <option key={value} value={value}>
                {`${value === "all" ? t("All tokens") : name} (${count})`}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span>{t("Closing date")}</span>
          <select
            value={f.range}
            onChange={(e) =>
              onChange({ ...f, range: e.target.value as Filters["range"] })
            }
          >
            {RANGES.map((value) => (
              <option key={value} value={value}>
                {rangeLabel[value]}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span>{t("Sort by")}</span>
          <select
            value={f.sort}
            onChange={(e) =>
              onChange({ ...f, sort: e.target.value as Filters["sort"] })
            }
          >
            {sorts.map((value) => (
              <option key={value} value={value}>
                {sortLabel[value]}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="market-filter-notes">
        {f.stage === "expired" && (
          <p>{t("Trading has ended. These markets await a final result.")}</p>
        )}
        {f.sort === "popular" && <p>{t("Popular ranks by open contracts.")}</p>}
        {(gameday > 0 || f.gameday) && (
          <label className="market-filter-toggle">
            <input
              type="checkbox"
              checked={f.gameday}
              onChange={(e) => onChange({ ...f, gameday: e.target.checked })}
            />
            {t("Show GameDay live markets ({n})", { n: gameday })}
          </label>
        )}
        {dirty && (
          <button
            type="button"
            className="text-button"
            onClick={() => onChange(DEFAULT_FILTERS)}
          >
            {t("Clear filters")}
          </button>
        )}
      </div>
    </div>
  );
}
