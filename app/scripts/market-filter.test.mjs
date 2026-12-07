// Market list tabs, search, date range and sorting.
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadTypeScript } from "./support/typescript.mjs";
const m = loadTypeScript(new URL("../lib/market-filter.ts", import.meta.url));
const NOW = 1_000_000_000;
const DAY = 86_400;
const item = (name, days, status = "open", contracts = 0, kind = "binary") => ({
  name,
  status,
  contracts,
  kind,
  close: NOW + days * DAY,
  text: `${name} ${kind === "multi" ? "Draw" : ""} Addr${name}`,
});
const all = [
  item("Beta", 5, "open", 10),
  item("alpha 10", 0.5, "open", 99, "multi"),
  item("alpha 2", 20, "open", 50),
  item("Old open", -1),
  item("Proposed early", 3, "proposed"),
  item("Older", -10, "frozen", 1, "multi"),
  item("Done", -2, "resolved", 5),
  item("Draft", 4, "draft"),
];
const names = (over = {}) =>
  [...m.filterMarkets(all, { ...m.DEFAULT_FILTERS, ...over }, NOW).list].map(
    (i) => i.name,
  );

test("a market is expired once trading is over without a final outcome", () => {
  const stage = (status, days) =>
    m.stageOf({ status, close: NOW + days * DAY }, NOW);
  assert.equal(stage("open", 1), "live");
  assert.equal(stage("open", 0), "expired");
  assert.equal(stage("frozen", 1), "expired");
  assert.equal(stage("proposed", 1), "expired");
  assert.equal(stage("draft", 1), "draft");
  assert.equal(stage("draft", -1), "expired");
  assert.equal(stage("resolved", 1), "resolved");
});
test("tabs and orders", () => {
  assert.deepEqual(names(), ["alpha 10", "Beta", "alpha 2"]);
  assert.deepEqual(names({ stage: "expired" }), [
    "Proposed early",
    "Old open",
    "Older",
  ]);
  assert.deepEqual(names({ stage: "resolved" }), ["Done"]);
  assert.equal(names({ stage: "all" }).length, all.length);
  assert.deepEqual(names({ stage: "all" }).slice(-3), [
    "Old open",
    "Done",
    "Older",
  ]);
  assert.deepEqual(names({ sort: "latest" }), ["alpha 2", "Beta", "alpha 10"]);
  assert.deepEqual(names({ sort: "popular" }), ["alpha 10", "alpha 2", "Beta"]);
  assert.deepEqual(names({ sort: "name" }), ["alpha 2", "alpha 10", "Beta"]);
  assert.deepEqual(names({ sort: "name-desc" }), [
    "Beta",
    "alpha 10",
    "alpha 2",
  ]);
});
test("search, type and date range combine", () => {
  assert.deepEqual(names({ query: "  ALPHA 2 " }), ["alpha 2"]);
  assert.deepEqual(names({ query: "draw alpha" }), ["alpha 10"]);
  assert.deepEqual(names({ query: "nothing" }), []);
  assert.deepEqual(names({ kind: "binary" }), ["Beta", "alpha 2"]);
  assert.deepEqual(names({ range: "1" }), ["alpha 10"]);
  assert.deepEqual(names({ range: "7" }), ["alpha 10", "Beta"]);
  assert.deepEqual(names({ stage: "expired", range: "7" }), [
    "Proposed early",
    "Old open",
  ]);
});
test("tab counts are what each tab would show", () => {
  const f = { ...m.DEFAULT_FILTERS, kind: "multi" };
  const r = m.filterMarkets(all, f, NOW);
  for (const [stage, n] of r.stages)
    assert.equal(names({ ...f, stage }).length, n, stage);
  for (const [kind, n] of r.kinds)
    assert.equal(names({ ...f, kind }).length, n, kind);
  assert.equal(all[0].name, "Beta"); // input order untouched
});
const USDC = "FUU2RPtv519UtUD2apwBRUM8BT2x2Kew71AxRRLMCAbd";
const BTC = "FggaZG7eJ5tpr2vmpNMbMCHkWkcw9n2Nhmf54g3wQwGk";
test("payment token filter: list, counts, and a picked token with no markets", () => {
  const paid = all.map((i, n) => ({ ...i, token: n % 3 === 0 ? BTC : USDC }));
  const pick = (over) =>
    m.filterMarkets(paid, { ...m.DEFAULT_FILTERS, ...over }, NOW);
  // Live: alpha 10 (USDC), Beta (BTC), alpha 2 (USDC).
  assert.deepEqual([...pick({ token: USDC }).list].map((i) => i.name), ["alpha 10", "alpha 2"]);
  assert.deepEqual([...pick({ token: BTC }).list].map((i) => i.name), ["Beta"]);
  const r = pick({});
  assert.deepEqual(Array.from(r.tokens, (t) => [...t]), [["all", 3], [USDC, 2], [BTC, 1]]);
  // Tabs and types count within the picked token.
  const usdc = pick({ token: USDC });
  for (const [stage, n] of usdc.stages)
    assert.equal(pick({ token: USDC, stage }).list.length, n, stage);
  for (const [kind, n] of usdc.kinds)
    assert.equal(pick({ token: USDC, kind }).list.length, n, kind);
  // A token from a shared link that matches nothing stays listed, so it can be cleared.
  const other = "So11111111111111111111111111111111111111112";
  const none = pick({ token: other });
  assert.equal(none.list.length, 0);
  assert.ok(none.tokens.some(([t, n]) => t === other && n === 0));
});
test("category filter: list, counts, and markets without a category", () => {
  const topics = ["sports", "crypto", undefined, "sports", "finance", "crypto", "politics", "sports"];
  const tagged = all.map((i, n) => ({ ...i, topic: topics[n] }));
  const pick = (over) =>
    m.filterMarkets(tagged, { ...m.DEFAULT_FILTERS, ...over }, NOW);
  // Live: alpha 10 (crypto), Beta (sports), alpha 2 (no category, so other).
  assert.deepEqual([...pick({ topic: "sports" }).list].map((i) => i.name), ["Beta"]);
  assert.deepEqual([...pick({ topic: "other" }).list].map((i) => i.name), ["alpha 2"]);
  const r = pick({});
  assert.deepEqual(Object.fromEntries(r.topics), {
    all: 3, sports: 1, crypto: 1, finance: 0, politics: 0, science: 0, other: 1,
  });
  // Tabs, types and tokens count within the picked category.
  const crypto = pick({ topic: "crypto" });
  for (const [stage, n] of crypto.stages)
    assert.equal(pick({ topic: "crypto", stage }).list.length, n, stage);
  for (const [kind, n] of crypto.kinds)
    assert.equal(pick({ topic: "crypto", kind }).list.length, n, kind);
  // Categories count within the picked tab.
  for (const [topic, n] of pick({ stage: "all" }).topics)
    assert.equal(pick({ stage: "all", topic }).list.length, n, topic);
});
test("filters survive the address; bad values fall back", () => {
  const f = {
    stage: "expired",
    kind: "multi",
    topic: "politics",
    sort: "popular",
    range: "7",
    query: "btc & eth",
    token: USDC,
    gameday: true,
  };
  const search = m.writeFilters("?market=1", f);
  assert.ok(search.includes("market=1"));
  assert.deepEqual({ ...m.readFilters(search) }, f);
  assert.equal(m.writeFilters(search, m.DEFAULT_FILTERS), "?market=1");
  assert.deepEqual(
    { ...m.readFilters("?status=x&sort=__proto__&days=9&type=&token=<script>&topic=football") },
    { ...m.DEFAULT_FILTERS },
  );
  assert.equal(m.writeFilters("", m.DEFAULT_FILTERS), "");
});
test("GameDay live markets are left out unless asked for", () => {
  const live = (name, days, status = "open") => ({
    ...item(name, days, status),
    gameday: true,
  });
  const listed = [
    ...all,
    live("Home score next", 0.1),
    live("Away score next", 0.1),
    live("Home score first", -1, "resolved"),
  ];
  const pick = (over = {}) =>
    m.filterMarkets(listed, { ...m.DEFAULT_FILTERS, ...over }, NOW);
  const shown = (over) => pick(over).list.map((i) => i.name);
  // Hidden by default: from the list and from every tab count.
  assert.deepEqual(shown(), names());
  assert.deepEqual(pick().stages, m.filterMarkets(all, m.DEFAULT_FILTERS, NOW).stages);
  // The switch says how many match the current tab and search.
  assert.equal(pick().gameday, 2);
  assert.equal(pick({ stage: "resolved" }).gameday, 1);
  assert.equal(pick({ query: "away" }).gameday, 1);
  // Switched on, they list and count like any market.
  assert.ok(shown({ gameday: true }).includes("Home score next"));
  assert.equal(
    pick({ gameday: true }).stages.find(([s]) => s === "live")[1],
    pick().stages.find(([s]) => s === "live")[1] + 2,
  );
  assert.equal(m.readFilters("?gameday=1").gameday, true);
  assert.equal(m.readFilters("?gameday=yes").gameday, false);
  assert.equal(m.writeFilters("", { ...m.DEFAULT_FILTERS, gameday: true }), "?gameday=1");
});
test("closeCountdown: compact time to close, closed once trading is over", () => {
  const { closeCountdown } = loadTypeScript(
    new URL("../lib/market-countdown.ts", import.meta.url),
  );
  const HOUR = 3_600;
  const MINUTE = 60;
  // Spread: results come from the loader's VM realm, which deepEqual rejects by prototype.
  const at = (seconds) => ({ ...closeCountdown(NOW + seconds, NOW, "en") });
  assert.deepEqual(at(DAY + 4 * HOUR), { closed: false, text: "1d 4h" });
  assert.deepEqual(at(2 * DAY), { closed: false, text: "2d" });
  assert.deepEqual(at(3 * HOUR + 12 * MINUTE), { closed: false, text: "3h 12m" });
  assert.deepEqual(at(5 * HOUR), { closed: false, text: "5h" });
  assert.deepEqual(at(45 * MINUTE), { closed: false, text: "45m" });
  assert.deepEqual(at(30), { closed: false, text: "<1m" });
  // Under a minute uses the locale's own unit, like every other span.
  const minute = new Intl.NumberFormat("hi", { style: "unit", unit: "minute", unitDisplay: "narrow" }).format(1);
  assert.equal(closeCountdown(NOW + 30, NOW, "hi").text, `<${minute}`);
  assert.deepEqual(at(0), { closed: true });
  assert.deepEqual(at(-60), { closed: true });
  assert.equal(closeCountdown(Number.NaN, NOW, "en"), null);
  assert.equal(closeCountdown(NOW + DAY, Number.POSITIVE_INFINITY, "en"), null);
});

test("clockCountdown: a ticking countdown with seconds", () => {
  const { clockCountdown } = loadTypeScript(
    new URL("../lib/market-countdown.ts", import.meta.url),
  );
  assert.equal(clockCountdown(5), "0m 05s");
  assert.equal(clockCountdown(3 * 3600 + 12 * 60 + 5), "3h 12m 05s");
  assert.equal(clockCountdown(2 * 86400 + 4 * 3600 + 12 * 60 + 5), "2d 04h 12m 05s");
  assert.equal(clockCountdown(59.9), "0m 59s");
  assert.equal(clockCountdown(0), null);
  assert.equal(clockCountdown(-1), null);
  assert.equal(clockCountdown(Number.NaN), null);
});
