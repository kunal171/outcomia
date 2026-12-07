/** Search, status tabs, category, type, payment token, date range and sorting
 * for the prediction market list. GameDay live markets, the in-play
 * sub-markets of a match, are left out unless asked for. */
import { TOPICS, type Topic } from "./market-categories";

export const STAGES = ["live", "expired", "resolved", "all"] as const;
export type StageTab = (typeof STAGES)[number];
export const SORTS = [
  "closing",
  "latest",
  "popular",
  "name",
  "name-desc",
] as const;
export type MarketSort = (typeof SORTS)[number];
/** Days around now; "any" does not limit. */
export const RANGES = ["any", "1", "7", "30"] as const;
export type MarketRange = (typeof RANGES)[number];
export const KINDS = ["all", "binary", "multi"] as const;
export type MarketKind = (typeof KINDS)[number];
export const TOPIC_TABS = ["all", ...TOPICS] as const;
export type TopicTab = (typeof TOPIC_TABS)[number];

export type Filters = {
  stage: StageTab;
  kind: MarketKind;
  topic: TopicTab;
  sort: MarketSort;
  range: MarketRange;
  query: string;
  /** Collateral mint address, or "all". */
  token: string;
  /** Also list GameDay live markets. */
  gameday: boolean;
};
export const DEFAULT_FILTERS: Filters = {
  stage: "live",
  kind: "all",
  topic: "all",
  token: "all",
  sort: "closing",
  range: "any",
  query: "",
  gameday: false,
};

export type Listed = {
  kind: "binary" | "multi";
  /** On-chain status: draft, open, frozen, proposed or resolved. */
  status: string;
  /** Trading close, in Unix seconds. */
  close: number;
  name: string;
  /** Everything the search looks at. */
  text: string;
  /** Contracts outstanding: what "popular" ranks by. */
  contracts: number;
  /** Collateral mint address: the token the market pays in. */
  token?: string;
  /** What the market is about, read from its name. */
  topic?: Topic;
  /** A GameDay live market: one of a match's in-play sub-markets. */
  gameday?: boolean;
};

/** A market whose trading is over but has no final outcome is "expired", even
 * while its account still says open. A draft that can still open is neither. */
export function stageOf(
  { status, close }: Pick<Listed, "status" | "close">,
  now: number,
): Exclude<StageTab, "all"> | "draft" {
  if (status === "resolved") return "resolved";
  if (status === "frozen" || status === "proposed" || now >= close)
    return "expired";
  return status === "draft" ? "draft" : "live";
}

/** Every word of the query must appear somewhere in the market's text. */
const matches = (item: Listed, query: string) => {
  const text = item.text.toLowerCase();
  return query
    .toLowerCase()
    .split(/\s+/)
    .every((word) => text.includes(word));
};

/** Inputs: markets, filters and the time in Unix seconds.
 * Returns: the sorted list to show, what each tab would show if picked with
 * the other filters unchanged, and how many GameDay live markets match. */
export function filterMarkets<T extends Listed>(
  items: T[],
  f: Filters,
  now: number,
) {
  const searched = items.filter(
    (item) =>
      matches(item, f.query.trim()) &&
      (f.range === "any" ||
        Math.abs(item.close - now) <= Number(f.range) * 86_400),
  );
  const base = f.gameday ? searched : searched.filter((item) => !item.gameday);
  const inStage = (item: T, stage: StageTab) =>
    stage === "all" || stageOf(item, now) === stage;
  const inKind = (item: T, kind: MarketKind) =>
    kind === "all" || item.kind === kind;
  const inToken = (item: T, token: string) =>
    token === "all" || item.token === token;
  const inTopic = (item: T, topic: TopicTab) =>
    topic === "all" || (item.topic ?? "other") === topic;
  const count = (
    stage: StageTab,
    kind: MarketKind,
    token = f.token,
    topic = f.topic,
  ) =>
    base.filter(
      (i) =>
        inStage(i, stage) &&
        inKind(i, kind) &&
        inToken(i, token) &&
        inTopic(i, topic),
    ).length;
  // Every token in the current tab and type, most markets first. A token
  // picked from a shared link still shows, with 0, so it can be cleared.
  const tokenCounts = new Map<string, number>();
  if (f.token !== "all") tokenCounts.set(f.token, 0);
  for (const i of base)
    if (
      i.token &&
      inStage(i, f.stage) &&
      inKind(i, f.kind) &&
      inTopic(i, f.topic)
    )
      tokenCounts.set(i.token, (tokenCounts.get(i.token) ?? 0) + 1);
  // Past markets read newest first; live ones soonest first.
  const past = f.stage === "expired" || f.stage === "resolved";
  const byName = (a: T, b: T) =>
    a.name.localeCompare(b.name, undefined, { numeric: true });
  const order: Record<MarketSort, (a: T, b: T) => number> = {
    closing: (a, b) =>
      past
        ? b.close - a.close
        : Number(a.close <= now) - Number(b.close <= now) ||
          (a.close <= now ? b.close - a.close : a.close - b.close),
    latest: (a, b) => b.close - a.close,
    popular: (a, b) => b.contracts - a.contracts,
    name: byName,
    "name-desc": (a, b) => byName(b, a),
  };
  const picked = (i: T) =>
    inStage(i, f.stage) &&
    inKind(i, f.kind) &&
    inToken(i, f.token) &&
    inTopic(i, f.topic);
  return {
    list: base
      .filter(picked)
      .sort((a, b) => order[f.sort](a, b) || byName(a, b)),
    gameday: searched.filter((i) => i.gameday && picked(i)).length,
    stages: STAGES.map((s) => [s, count(s, f.kind)] as const),
    kinds: KINDS.map((k) => [k, count(f.stage, k)] as const),
    topics: TOPIC_TABS.map(
      (c) => [c, count(f.stage, f.kind, f.token, c)] as const,
    ),
    tokens: [
      ["all", count(f.stage, f.kind, "all")] as const,
      ...[...tokenCounts]
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .map(([token, n]) => [token, n] as const),
    ],
  };
}

const one = <T extends string>(
  options: readonly T[],
  value: string | null,
  fallback: T,
) => (options.includes(value as T) ? (value as T) : fallback);

/** Reads filters from a page address; unknown values fall back to defaults. */
export function readFilters(search: string): Filters {
  const p = new URLSearchParams(search);
  return {
    stage: one(STAGES, p.get("status"), DEFAULT_FILTERS.stage),
    kind: one(KINDS, p.get("type"), DEFAULT_FILTERS.kind),
    topic: one(TOPIC_TABS, p.get("topic"), DEFAULT_FILTERS.topic),
    sort: one(SORTS, p.get("sort"), DEFAULT_FILTERS.sort),
    range: one(RANGES, p.get("days"), DEFAULT_FILTERS.range),
    query: (p.get("q") ?? "").slice(0, 100),
    token: /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(p.get("token") ?? "")
      ? p.get("token")!
      : DEFAULT_FILTERS.token,
    gameday: p.get("gameday") === "1",
  };
}

/** Writes filters into an address, keeping unrelated parameters. */
export function writeFilters(search: string, f: Filters): string {
  const p = new URLSearchParams(search);
  for (const [key, value, unset] of [
    ["status", f.stage, DEFAULT_FILTERS.stage],
    ["type", f.kind, DEFAULT_FILTERS.kind],
    ["topic", f.topic, DEFAULT_FILTERS.topic],
    ["sort", f.sort, DEFAULT_FILTERS.sort],
    ["days", f.range, DEFAULT_FILTERS.range],
    ["token", f.token, DEFAULT_FILTERS.token],
    ["q", f.query.trim(), ""],
  ] as const)
    if (value === unset) p.delete(key);
    else p.set(key, value);
  if (f.gameday) p.set("gameday", "1");
  else p.delete("gameday");
  const text = p.toString();
  return text ? `?${text}` : "";
}
