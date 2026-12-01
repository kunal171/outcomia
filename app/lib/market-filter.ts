/** Search, status tabs, date range and sorting for the prediction market list. */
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

export type Filters = {
  stage: StageTab;
  kind: MarketKind;
  sort: MarketSort;
  range: MarketRange;
  query: string;
};
export const DEFAULT_FILTERS: Filters = {
  stage: "live",
  kind: "all",
  sort: "closing",
  range: "any",
  query: "",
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
 * Returns: the sorted list to show, and what each tab would show if picked with
 * the other filters unchanged. */
export function filterMarkets<T extends Listed>(
  items: T[],
  f: Filters,
  now: number,
) {
  const base = items.filter(
    (item) =>
      matches(item, f.query.trim()) &&
      (f.range === "any" ||
        Math.abs(item.close - now) <= Number(f.range) * 86_400),
  );
  const inStage = (item: T, stage: StageTab) =>
    stage === "all" || stageOf(item, now) === stage;
  const inKind = (item: T, kind: MarketKind) =>
    kind === "all" || item.kind === kind;
  const count = (stage: StageTab, kind: MarketKind) =>
    base.filter((i) => inStage(i, stage) && inKind(i, kind)).length;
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
  return {
    list: base
      .filter((i) => inStage(i, f.stage) && inKind(i, f.kind))
      .sort((a, b) => order[f.sort](a, b) || byName(a, b)),
    stages: STAGES.map((s) => [s, count(s, f.kind)] as const),
    kinds: KINDS.map((k) => [k, count(f.stage, k)] as const),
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
    sort: one(SORTS, p.get("sort"), DEFAULT_FILTERS.sort),
    range: one(RANGES, p.get("days"), DEFAULT_FILTERS.range),
    query: (p.get("q") ?? "").slice(0, 100),
  };
}

/** Writes filters into an address, keeping unrelated parameters. */
export function writeFilters(search: string, f: Filters): string {
  const p = new URLSearchParams(search);
  for (const [key, value, unset] of [
    ["status", f.stage, DEFAULT_FILTERS.stage],
    ["type", f.kind, DEFAULT_FILTERS.kind],
    ["sort", f.sort, DEFAULT_FILTERS.sort],
    ["days", f.range, DEFAULT_FILTERS.range],
    ["q", f.query.trim(), ""],
  ] as const)
    if (value === unset) p.delete(key);
    else p.set(key, value);
  const text = p.toString();
  return text ? `?${text}` : "";
}
