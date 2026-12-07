/** Reads a verified evidence document into something the evidence dialog
 * can lay out: a match score, a price against its strike, a written result,
 * or labelled rows for any other JSON. Evidence is untrusted: values stay
 * text, and only HTTPS and ar:// references become links. */
import { rulesDocumentUrl } from "./prediction-display";

export interface Link {
  href: string;
  label: string;
}
export interface Row {
  label: string;
  value: string | Link | Row[];
}
export interface LiveDecision {
  market: string;
  slug: string;
  outcome: string;
  correction: boolean;
}
/** What a GameDay live market's slug says about it. */
export type LiveSlug =
  | { type: "first"; side: "home" | "away" }
  | { type: "next"; side: "home" | "away"; n: number; score: string }
  | { type: "nth"; side: "home" | "away"; n: number }
  | { type: "total"; n: number };

export type EvidenceView =
  | {
      kind: "live";
      home: string;
      away: string;
      score: { home: number; away: number };
      status: string | null;
      minute: number | null;
      league: string | null;
      kickoff: string | null;
      goals: {
        minute: string;
        side: "home" | "away" | null;
        detail: string | null;
      }[];
      decisions: LiveDecision[];
      observedAt: string | null;
      source: Link | null;
    }
  | {
      kind: "withdrawn";
      note: string;
      markets: { market: string; slug: string }[];
      observedAt: string | null;
    }
  | {
      kind: "price";
      asset: string;
      outcome: string | null;
      /** USD decimals as the source wrote them. */
      price: string | null;
      at: number | null;
      strike: string | null;
      comparator: "above" | "below" | null;
      request: Link | null;
      rules: Link | null;
      retrievedAt: string | null;
      sources: Link[];
    }
  | {
      kind: "result";
      outcome: string | null;
      result: string;
      playedAt: string | null;
      observedAt: string | null;
      sources: Link[];
      notes: Row[];
    }
  | { kind: "generic"; rows: Row[] };

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
const isObject = (v: unknown): v is Record<string, Json> =>
  !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown) => (typeof v === "string" && v.trim() ? v : null);
const num = (v: unknown) => {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
};

const decimal = (v: unknown) => (num(v) === null ? null : String(v));

/** An https: or ar:// reference as a link; anything else is not one. */
export function linkOf(value: unknown): Link | null {
  const text = str(value);
  if (!text || !/^(https:\/\/|ar:\/\/)/.test(text)) return null;
  const href = rulesDocumentUrl(text);
  if (!href) return null;
  if (text.startsWith("ar://")) return { href, label: text };
  const url = new URL(href);
  return { href, label: url.hostname.replace(/^www\./, "") };
}

/** "dateNote" and "date_note" read as "Date note". */
export function humanize(key: string) {
  const words = key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .trim()
    .toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** Labelled rows for any JSON value, a few levels deep. */
export function rowsOf(value: Json, depth = 0): Row[] {
  const entries: [string, Json][] = Array.isArray(value)
    ? value.map((v, i) => [`${i + 1}`, v])
    : isObject(value)
      ? Object.entries(value)
      : [];
  const rows: Row[] = [];
  for (const [key, v] of entries) {
    const label = Array.isArray(value) ? `#${key}` : humanize(key);
    if (v === null || v === "") continue;
    if (typeof v !== "object") {
      rows.push({ label, value: linkOf(v) ?? String(v) });
    } else if (
      Array.isArray(v) &&
      v.every((x) => x === null || typeof x !== "object")
    ) {
      const links = v.map(linkOf);
      if (links.length && links.every(Boolean))
        rows.push(...(links as Link[]).map((l) => ({ label, value: l })));
      else rows.push({ label, value: v.filter((x) => x !== null).join(", ") });
    } else if (depth >= 3) {
      rows.push({
        label,
        value: Array.isArray(v)
          ? `${v.length} items`
          : `${Object.keys(v).length} fields`,
      });
    } else {
      rows.push({ label, value: rowsOf(v, depth + 1) });
    }
  }
  return rows;
}

/** `goal-1-home`, `goal-3-away-1-1`, `goal-2-home` (older) and `goals-3`. */
export function liveSlug(slug: string): LiveSlug | null {
  const goal = /^goal-(\d+)-(home|away)(?:-(\d+)-(\d+))?$/.exec(slug);
  if (goal) {
    const n = Number(goal[1]),
      side = goal[2] as "home" | "away";
    if (n === 1) return { type: "first", side };
    return goal[3] !== undefined
      ? { type: "next", side, n, score: `${goal[3]}-${goal[4]}` }
      : { type: "nth", side, n };
  }
  const total = /^goals-(\d+)$/.exec(slug);
  return total ? { type: "total", n: Number(total[1]) } : null;
}

function live(doc: Record<string, Json>): EvidenceView | null {
  const feed = isObject(doc.response) ? doc.response.response : null;
  const fx = Array.isArray(feed) && isObject(feed[0]) ? feed[0] : null;
  if (!fx || !Array.isArray(doc.decisions)) return null;
  const teams = isObject(fx.teams) ? fx.teams : {};
  const home = isObject(teams.home) ? teams.home : {},
    away = isObject(teams.away) ? teams.away : {};
  const fixture = isObject(fx.fixture) ? fx.fixture : {};
  const status = isObject(fixture.status) ? fixture.status : {};
  const goalsNow = isObject(fx.goals) ? fx.goals : {};
  const regulation = isObject(doc.regulationScore)
    ? doc.regulationScore
    : goalsNow;
  const sideOf = (team: Json) => {
    const id = isObject(team) ? team.id : null;
    return id === home.id ? "home" : id === away.id ? "away" : null;
  };
  const events = Array.isArray(fx.events) ? fx.events.filter(isObject) : [];
  return {
    kind: "live",
    home: str(home.name) ?? "Home",
    away: str(away.name) ?? "Away",
    score: { home: num(regulation.home) ?? 0, away: num(regulation.away) ?? 0 },
    status: str(status.long) ?? str(status.short),
    minute: num(status.elapsed),
    league: isObject(fx.league) ? str(fx.league.name) : null,
    kickoff: str(fixture.date),
    goals: events
      .filter((e) => e.type === "Goal")
      .map((e) => {
        const time = isObject(e.time) ? e.time : {};
        const extra = num(time.extra);
        const detail = str(e.detail);
        return {
          minute: `${num(time.elapsed) ?? "?"}${extra ? `+${extra}` : ""}'`,
          side: sideOf(e.team),
          detail: detail && detail !== "Normal Goal" ? detail : null,
        };
      }),
    decisions: doc.decisions.filter(isObject).map((d) => ({
      market: str(d.market) ?? "",
      slug: str(d.slug) ?? "",
      outcome: str(d.outcome) ?? "",
      correction: d.correction === true,
    })),
    observedAt: str(doc.observedAt),
    source: linkOf(doc.source),
  };
}

function price(doc: Record<string, Json>): EvidenceView | null {
  if (!("strikeUsd" in doc) || !("point" in doc)) return null;
  const request = str(doc.request);
  let asset = "Price";
  let path = "";
  try {
    path = request ? new URL(request).pathname : "";
  } catch {
    path = "";
  }
  if (path) {
    const coin = /\/coins\/([^/]+)\//.exec(path)?.[1];
    const pool = /\/pools\/([^/]+)\//.exec(path)?.[1];
    if (coin)
      asset = coin
        .split("-")
        .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
        .join(" ");
    else if (pool) asset = `Pool ${pool.slice(0, 4)}…${pool.slice(-4)}`;
  }
  const point = isObject(doc.point) ? doc.point : null;
  const comparator =
    doc.comparator === "above" || doc.comparator === "below"
      ? doc.comparator
      : null;
  return {
    kind: "price",
    asset,
    outcome: str(doc.outcome),
    price: point ? decimal(point.priceUsd) : null,
    at: point ? num(point.timestamp) : null,
    strike: decimal(doc.strikeUsd),
    comparator,
    request: linkOf(request),
    rules: linkOf(doc.rules),
    retrievedAt: str(doc.retrievedAt),
    sources: (Array.isArray(doc.sources) ? doc.sources : [])
      .map((s) => linkOf(isObject(s) ? s.url : s))
      .filter((l): l is Link => !!l),
  };
}

const RESULT_KEYS = new Set([
  "market",
  "kind",
  "outcome",
  "result",
  "playedAt",
  "observedAt",
  "sources",
]);
function result(doc: Record<string, Json>): EvidenceView | null {
  const text = str(doc.result);
  if (!text) return null;
  const rest = Object.fromEntries(
    Object.entries(doc).filter(([k]) => !RESULT_KEYS.has(k)),
  );
  return {
    kind: "result",
    outcome: str(doc.outcome),
    result: text,
    playedAt: str(doc.playedAt),
    observedAt: str(doc.observedAt),
    sources: (Array.isArray(doc.sources) ? doc.sources : [])
      .map(linkOf)
      .filter((l): l is Link => !!l),
    notes: rowsOf(rest),
  };
}

/** The view of a verified JSON evidence document, or null if it isn't JSON. */
export function describeEvidence(json: string | null): EvidenceView | null {
  if (!json) return null;
  let doc: Json;
  try {
    doc = JSON.parse(json) as Json;
  } catch {
    return null;
  }
  if (!isObject(doc)) return { kind: "generic", rows: rowsOf(doc) };
  if (str(doc.note) && Array.isArray(doc.markets) && "fixture" in doc)
    return {
      kind: "withdrawn",
      note: str(doc.note)!,
      markets: doc.markets.filter(isObject).map((m) => ({
        market: str(m.market) ?? "",
        slug: str(m.slug) ?? "",
      })),
      observedAt: str(doc.observedAt),
    };
  return (
    live(doc) ??
    price(doc) ??
    result(doc) ?? { kind: "generic", rows: rowsOf(doc) }
  );
}

/** Short form of a long address or hash: `HvU4…SvHH`. */
export const shortId = (id: string) =>
  id.length > 12 ? `${id.slice(0, 4)}…${id.slice(-4)}` : id;
