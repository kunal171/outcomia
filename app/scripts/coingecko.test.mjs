// CoinGecko price markets: exact prices, rules wording, settlement picking and
// the server client (with a fake transport: no network).
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadTypeScript } from "./support/typescript.mjs";
const decimal = loadTypeScript(new URL("../lib/coingecko/decimal.ts", import.meta.url));
const ref = loadTypeScript(new URL("../lib/coingecko/price-reference.ts", import.meta.url));
const analysis = loadTypeScript(new URL("../lib/coingecko/market-price-analysis.ts", import.meta.url));
const settle = loadTypeScript(new URL("../lib/coingecko/settlement.ts", import.meta.url));
const server = loadTypeScript(new URL("../lib/coingecko/server.ts", import.meta.url));
const plain = (value) => JSON.parse(JSON.stringify(value));

const OBS = 1798675200; // 31 Dec 2026, 00:00 UTC
const BONK = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
const POOL = "31p1hptjhFo6ZD8oBqkfutNXQKGGPyi7YcEAfsyKW777";
const coinRef = {
  version: 1,
  provider: "coingecko",
  asset: { kind: "coin", coinId: "solana", symbol: "sol", name: "Solana" },
  comparator: "above",
  strikeUsd: "150",
  observationTimestamp: OBS,
};
const tokenRef = {
  ...coinRef,
  asset: { kind: "solana-token", tokenAddress: BONK, poolAddress: POOL, symbol: "Bonk", name: "Bonk" },
  comparator: "below",
  strikeUsd: "0.0000025",
};

test("JSON numbers become exact decimals, exponents included", () => {
  assert.equal(decimal.decimalFromNumber(64.11478329186902), "64.11478329186902");
  assert.equal(decimal.decimalFromNumber(2.0829500496520084e-6), "0.0000020829500496520084");
  assert.equal(decimal.decimalFromNumber(2.08e-7), "0.000000208");
  assert.equal(decimal.decimalFromNumber(1e21), "1000000000000000000000");
  assert.equal(decimal.decimalFromNumber(0), "0");
  assert.throws(() => decimal.decimalFromNumber(-1));
  assert.throws(() => decimal.decimalFromNumber(Number.NaN));
});

test("strike distances: cards measure the price, the builder measures the strike", () => {
  // Cards: "-7.7% from the $52,200 strike" means the price is 7.7% under it.
  assert.equal(decimal.percentFrom("200", "150"), -25);
  // Builder: "+33.33% from the current price" means the strike is above it.
  assert.equal(decimal.strikeFromPrice("200", "150").toFixed(2), "33.33");
  assert.equal(decimal.strikeFromPrice("62.5", "62.54").toFixed(2), "-0.06");
  assert.equal(decimal.strikeFromPrice("1", "0"), null);
  assert.equal(decimal.strikeFromPrice("x", "1"), null);
});

test("decimal comparison is exact at any scale", () => {
  assert.equal(decimal.compareDecimal("0.0000025", "0.00000249999999"), 1);
  assert.equal(decimal.compareDecimal("150", "150.000"), 0);
  assert.equal(decimal.compareDecimal("149.99", "150"), -1);
  assert.throws(() => decimal.compareDecimal("1e-7", "1"));
});

test("a valid reference parses; anything off is rejected", () => {
  assert.deepEqual(plain(ref.parsePriceReference(coinRef)), coinRef);
  assert.deepEqual(plain(ref.parsePriceReference(tokenRef)), tokenRef);
  const bad = [
    { ...coinRef, version: 2 },
    { ...coinRef, provider: "pyth" },
    { ...coinRef, comparator: "at" },
    { ...coinRef, strikeUsd: "0" },
    { ...coinRef, strikeUsd: 150 },
    { ...coinRef, strikeUsd: "1e3" },
    { ...coinRef, observationTimestamp: OBS + 60 },
    { ...coinRef, asset: { ...coinRef.asset, coinId: "../etc" } },
    { ...coinRef, asset: { ...coinRef.asset, symbol: "" } },
    { ...tokenRef, asset: { ...tokenRef.asset, poolAddress: "0xabc" } },
    null,
    "x",
  ];
  for (const value of bad) assert.equal(ref.parsePriceReference(value), null, JSON.stringify(value));
});

test("the reference is read from a rules document's additionalRules", () => {
  assert.equal(ref.priceReferenceFromRules({ question: "x" }), null);
  assert.equal(
    ref.priceReferenceFromRules({ additionalRules: { priceReference: coinRef } }).asset.coinId,
    "solana",
  );
});

test("verified legacy contracts get display-only quotes for their exact assets", () => {
  const resolutionSource = "CoinGecko daily USD price page, cross-checked on Coinbase and Kraken.";
  for (const [question, expected] of [
    ["Will Bitcoin's CoinGecko daily close for 15 December 2026 be above $62,000?", ["bitcoin"]],
    ["Will Ethereum (ETH) trade at or below $1,500 at any time before 1 January?", ["ethereum"]],
    ["Will the SOL/USD price be at or above $80.00 at 31 December?", ["solana"]],
    ["Which range will Solana's CoinGecko daily close for 31 December fall in?", ["solana"]],
    ["Which of Bitcoin, Ethereum and Solana will have the highest percentage change in its CoinGecko daily close?", ["bitcoin", "ethereum", "solana"]],
  ]) {
    const doc = { question, resolutionSource };
    const context = analysis.marketPriceAnalysis({ doc, verified: true });
    assert.equal(context.kind, "context");
    assert.deepEqual(plain(context.assets.map(({ coinId }) => coinId)), expected);
    assert.equal(analysis.marketPriceAnalysis({ doc, verified: false }), null);
  }
  for (const doc of [
    { question: "Will Solana have an outage?", resolutionSource },
    { question: "Will Bitcoin trade at or above $60,000?", resolutionSource: "Coinbase only" },
    { question: "Which range will the WETH daily close fall in?", resolutionSource },
    {
      question: "Will Bitcoin trade at or above $60,000?", resolutionSource,
      additionalRules: { priceReference: { provider: "coingecko", version: 2 } },
    },
  ]) assert.equal(analysis.marketPriceAnalysis({ doc, verified: true }), null);
});

test("a verified structured reference keeps its settlement view on binary markets", () => {
  const rules = {
    verified: true,
    doc: { question: "Will Solana trade above $150?", additionalRules: { priceReference: coinRef } },
  };
  assert.deepEqual(plain(analysis.marketPriceAnalysis(rules)), { kind: "settlement", reference: coinRef });
  assert.deepEqual(plain(analysis.marketPriceAnalysis(rules, "multi")), {
    kind: "context", assets: [coinRef.asset], observationTimestamp: OBS,
  });
  assert.equal(analysis.marketPriceAnalysis({ ...rules, verified: false }), null);
});

test("strictly past the strike is YES; a tie is NO", () => {
  assert.equal(ref.outcomeFor(coinRef, "150.01"), "YES");
  assert.equal(ref.outcomeFor(coinRef, "150"), "NO");
  assert.equal(ref.outcomeFor(coinRef, "149"), "NO");
  assert.equal(ref.outcomeFor(tokenRef, "0.0000024"), "YES");
  assert.equal(ref.outcomeFor(tokenRef, "0.0000025"), "NO");
});

test("rules text names the exact request, time and tie rule", () => {
  const text = ref.priceRulesText(coinRef);
  assert.equal(text.question, "Will Solana (SOL) trade above 150 USD at 31 Dec 2026, 00:00 UTC?");
  assert.match(text.resolutionSource, /\/coins\/solana\/market_chart\/range\?vs_currency=usd&from=1798671600&to=1798675200&precision=full/);
  assert.match(text.yesCriteria, /strictly above 150 USD/);
  assert.match(text.noCriteria, /at or below 150 USD/);
  assert.match(text.description, /1798675200000 ms/);
  const pool = ref.priceRulesText(tokenRef);
  assert.match(pool.resolutionSource, new RegExp(`pools/${POOL}/ohlcv/hour`));
  assert.match(pool.yesCriteria, /opens at 1798671600/);
  assert.ok(ref.priceMarketName(coinRef).length <= 64);
  assert.equal(ref.priceMarketName(coinRef), "SOL above $150 on 31 Dec 2026 00:00 UTC");
});

test("coin settlement takes the exact hour, else the latest point in the hour before", () => {
  const ms = (s) => s * 1000;
  const exact = { prices: [[ms(OBS - 600), 149], [ms(OBS), 151.5], [ms(OBS + 300), 99]] };
  assert.deepEqual(plain(settle.coinSettlement(exact, OBS)), { timestamp: OBS, priceUsd: "151.5" });
  const gap = { prices: [[ms(OBS - 3000), 148], [ms(OBS - 1200), 149.25]] };
  assert.deepEqual(plain(settle.coinSettlement(gap, OBS)), { timestamp: OBS - 1200, priceUsd: "149.25" });
  assert.equal(settle.coinSettlement({ prices: [[ms(OBS - 3601), 1]] }, OBS), null);
  assert.throws(() => settle.coinSettlement({}, OBS));
});

test("pool settlement takes the candle closing at the hour, carrying a quiet pool forward a day", () => {
  const body = (rows) => ({ data: { attributes: { ohlcv_list: rows } } });
  const candle = (open, close) => [open, 1, 1, 1, close, 10];
  assert.deepEqual(
    plain(settle.poolSettlement(body([candle(OBS, 9), candle(OBS - 3600, 2.1e-6), candle(OBS - 7200, 2e-6)]), OBS)),
    { timestamp: OBS, priceUsd: "0.0000021" },
  );
  assert.deepEqual(
    plain(settle.poolSettlement(body([candle(OBS - 5 * 3600, 3e-6)]), OBS)),
    { timestamp: OBS - 4 * 3600, priceUsd: "0.000003" },
  );
  assert.equal(settle.poolSettlement(body([candle(OBS - 25 * 3600, 1)]), OBS), null);
});

test("series are sorted, and the 24h change reads from a day back", () => {
  const prices = [];
  for (let h = 48; h >= 0; h--) prices.push([(OBS - h * 3600) * 1000, h === 24 ? 100 : 110]);
  const series = settle.coinSeries({ prices: prices.reverse() });
  assert.equal(series[0][0], OBS - 48 * 3600);
  assert.equal(Math.round(settle.change24h(series)), 10);
  assert.equal(settle.change24h([[OBS, "1"]]), null);
});

test("config: the key picks the plan; no key uses the public APIs", () => {
  const pro = server.coingeckoConfig({ COINGECKO_API_KEY: "k" });
  assert.equal(pro.plan, "pro");
  assert.equal(pro.apiRoot, "https://pro-api.coingecko.com/api/v3");
  assert.deepEqual(plain(pro.headers), { "x-cg-pro-api-key": "k" });
  const demo = server.coingeckoConfig({ COINGECKO_API_KEY: "k", COINGECKO_API_PLAN: "demo" });
  assert.deepEqual(plain(demo.headers), { "x-cg-demo-api-key": "k" });
  assert.equal(demo.onchainRoot, "https://api.coingecko.com/api/v3/onchain");
  const open = server.coingeckoConfig({});
  assert.equal(open.plan, "public");
  assert.equal(open.onchainRoot, "https://api.geckoterminal.com/api/v2");
  assert.deepEqual(plain(open.headers), {});
});

function fakeTransport(routes) {
  const calls = [];
  const transport = async (url, init) => {
    calls.push({ url: String(url), headers: init.headers });
    for (const [pattern, reply] of routes)
      if (pattern.test(String(url))) {
        const [status, body] = typeof reply === "function" ? reply(String(url)) : reply;
        return new Response(JSON.stringify(body), { status });
      }
    return new Response("{}", { status: 404 });
  };
  return { transport, calls };
}

test("settlement waits 15 minutes, then reads once and caches the final point", async () => {
  let nowMs = OBS * 1000;
  const { transport, calls } = fakeTransport([
    [/market_chart\/range/, [200, { prices: [[OBS * 1000, 151]] }]],
  ]);
  const cg = server.createCoinGecko({ COINGECKO_API_KEY: "secret" }, transport, () => nowMs);
  assert.equal((await cg.settlement(coinRef.asset, OBS)).status, "pending");
  assert.equal(calls.length, 0);
  nowMs += 15 * 60_000;
  const first = await cg.settlement(coinRef.asset, OBS);
  await cg.settlement(coinRef.asset, OBS);
  assert.deepEqual(plain(first), { status: "settled", point: { timestamp: OBS, priceUsd: "151" } });
  assert.equal(calls.length, 1, "cached");
  assert.equal(calls[0].headers["x-cg-pro-api-key"], "secret");
  assert.match(calls[0].url, /^https:\/\/pro-api\.coingecko\.com\/api\/v3\/coins\/solana\/market_chart\/range\?/);
  await assert.rejects(cg.settlement(coinRef.asset, OBS + 1), /Invalid observation/);
});

test("rate limits surface as unavailable and are not cached", async () => {
  let status = 429;
  const { transport, calls } = fakeTransport([
    [/market_chart/, () => [status, { prices: [[OBS * 1000, 1]] }]],
  ]);
  const cg = server.createCoinGecko({}, transport, () => OBS * 1000);
  await assert.rejects(cg.quote(coinRef.asset), (e) => e.name === "CoinGeckoUnavailable");
  status = 200;
  assert.equal((await cg.quote(coinRef.asset)).priceUsd, "1");
  assert.equal(calls.length, 2);
});

test("a Solana mint with a CoinGecko id searches as that coin", async () => {
  const { transport } = fakeTransport([
    [/tokens\/[^/]+\/pools/, [200, { data: [] }]],
    [/tokens\//, [200, { data: { attributes: { symbol: "Bonk", name: "Bonk", coingecko_coin_id: "bonk", image_url: "https://x/y.png" } } }]],
  ]);
  const cg = server.createCoinGecko({}, transport, () => 0);
  const [hit] = await cg.search(BONK);
  assert.deepEqual(plain(hit.asset), { kind: "coin", coinId: "bonk", symbol: "Bonk", name: "Bonk" });
});

test("a long-tail Solana mint uses its deepest pool", async () => {
  const deep = POOL;
  const shallow = "5zpyutJu9ee6jFymDGoK7F6S5Kczqtc9FomP3ueKuyA9";
  const { transport, calls } = fakeTransport([
    [/tokens\/[^/]+\/pools/, [200, { data: [
      { attributes: { address: shallow, reserve_in_usd: "10" } },
      { attributes: { address: deep, reserve_in_usd: "5000" } },
    ] }]],
    [/tokens\//, [200, { data: { attributes: { symbol: "TAIL", name: "Long Tail", coingecko_coin_id: null } } }]],
  ]);
  const cg = server.createCoinGecko({}, transport, () => 0);
  const [hit] = await cg.search(BONK);
  assert.equal(hit.asset.kind, "solana-token");
  assert.equal(hit.asset.poolAddress, deep);
  assert.ok(calls.every((c) => c.url.startsWith("https://api.geckoterminal.com/api/v2/networks/solana/")));
});

test("generated price-market names are recognised; others are not", () => {
  for (const reference of [
    coinRef,
    { ...coinRef, comparator: "below", strikeUsd: "0.0000025" },
    { ...coinRef, asset: { ...coinRef.asset, symbol: "Ünïcode" } },
  ])
    assert.ok(ref.looksLikePriceMarketName(ref.priceMarketName(reference)), ref.priceMarketName(reference));
  for (const name of ["Will SOL be above $150?", "SOL above 150 on Friday", "", null])
    assert.equal(ref.looksLikePriceMarketName(name), false, String(name));
});

const history = loadTypeScript(new URL("../lib/coingecko/history.ts", import.meta.url));
const DAY_S = 86_400;
const utc = (y, m, d) => Date.UTC(y, m - 1, d) / 1000;

test("history: one price a day, same date and month range in past years", () => {
  const raw = [];
  for (let t = utc(2020, 12, 1); t < utc(2024, 1, 5); t += DAY_S) raw.push([t, 100 + (t - utc(2020, 12, 1)) / DAY_S]);
  raw.push([utc(2023, 12, 31) + 3600, 1], [Number.NaN, 5], [utc(2021, 1, 1), -1]);
  const daily = history.normalizeDaily(raw);
  assert.equal(daily.length, raw.length - 3, "one point per day, bad rows dropped");
  const observation = utc(2024, 12, 31);
  assert.deepEqual(plain(history.sameDatePastYears(daily, observation)).map((r) => r.year), [2023, 2022, 2021, 2020]);
  const month = plain(history.monthRangePastYears(daily, observation));
  assert.deepEqual(month.map((r) => r.year), [2023, 2022, 2021, 2020]);
  assert.equal(month[0].days, 31);
  assert.equal(month[0].highUsd - month[0].lowUsd, 30);
  assert.deepEqual(plain(history.monthRangePastYears(daily, observation, 32)), [], "short months are left out");
  // 29 February matches leap years only.
  assert.deepEqual(plain(history.sameDatePastYears(daily, utc(2028, 2, 29))).map((r) => r.year), []);
});

test("history: base rate counts windows that end past the needed move", () => {
  // Doubles every 10 days, then halves for the next 10, repeating.
  const series = [];
  for (let i = 0; i < 400; i++) series.push([utc(2022, 1, 1) + i * DAY_S, Math.floor(i / 10) % 2 === 0 ? 100 : 200]);
  const up = history.baseRate(series, 100, 150, "above", 10);
  assert.equal(up.samples, 390);
  assert.ok(Math.abs(up.rate - 0.5) < 0.05, String(up.rate));
  assert.equal(up.sinceYear, 2022);
  assert.equal(history.baseRate(series, 100, 250, "above", 10).rate, 0);
  // Every window ends at 0.5x or 2x here, so "below 1.5x" is the complement.
  const down = history.baseRate(series, 100, 150, "below", 10);
  assert.equal(Math.round(down.rate * down.samples) + Math.round(up.rate * up.samples), up.samples);
  assert.equal(history.baseRate(series, 100, 150, "above", 10, 1000), null, "too few windows");
  assert.equal(history.baseRate(series, 0, 150, "above", 10), null);
  assert.equal(history.daysLeft(0, DAY_S * 3 + 100), 3);
  assert.equal(history.daysLeft(0, 60), 1);
  assert.equal(history.daysLeft(10, 10), null);
});

test("history: move spread and the last 30 days", () => {
  // Up 10% one day, down 10% the next, from 100.
  const series = [];
  let price = 100;
  for (let i = 0; i < 200; i++) {
    series.push([utc(2025, 1, 1) + i * DAY_S, price]);
    price = i % 2 === 0 ? price * 1.1 : price / 1.1;
  }
  const one = history.moveStats(series, 1);
  assert.equal(one.samples, 199);
  assert.ok(Math.abs(one.typicalPct - 10) < 1e-9 || Math.abs(one.typicalPct - 9.0909) < 1e-3);
  assert.ok(one.lowPct < 0 && one.highPct > 0);
  assert.ok(Math.abs(one.upShare - 0.5) < 0.01);
  const two = history.moveStats(series, 2);
  assert.ok(Math.abs(two.typicalPct) < 1e-9, "every 2-day window ends where it started");
  assert.equal(history.moveStats(series, 1, 500), null);
  const recent = history.recentStats(series, 120, 30);
  assert.equal(recent.highUsd, 120, "the live price counts");
  assert.ok(Math.abs(recent.lowUsd - 100) < 1e-9);
  assert.ok(recent.changePct > 0);
  assert.equal(history.recentStats(series.slice(0, 3), 100, 30), null);
});

test("history: coins read since 2013 once a day; pools by daily candle", async () => {
  const { transport, calls } = fakeTransport([
    [/market_chart\/range/, [200, { prices: [[utc(2013, 4, 28) * 1000, 135.3], [utc(2013, 4, 29) * 1000, 141.96]] }]],
    [/ohlcv\/day/, [200, { data: { attributes: { ohlcv_list: [[utc(2025, 1, 2), 1, 2, 0.5, 1.5, 9], [utc(2025, 1, 1), 1, 2, 0.5, 1.2, 9]] } } }]],
  ]);
  const nowMs = (utc(2026, 12, 4) + 5 * 3600) * 1000;
  const cg = server.createCoinGecko({}, transport, () => nowMs);
  assert.deepEqual(plain(await cg.history(coinRef.asset)), [[utc(2013, 4, 28), 135.3], [utc(2013, 4, 29), 141.96]]);
  await cg.history(coinRef.asset);
  assert.equal(calls.length, 1, "cached");
  assert.match(calls[0].url, new RegExp(`from=1367107200&to=${utc(2026, 12, 4)}`));
  const pool = await cg.history({ kind: "solana-token", tokenAddress: BONK, poolAddress: POOL });
  assert.deepEqual(plain(pool), [[utc(2025, 1, 1), 1.2], [utc(2025, 1, 2), 1.5]], "named by each day's open, oldest first");
  assert.match(calls[1].url, /ohlcv\/day\?aggregate=1&before_timestamp=\d+&limit=1000/);
});

const budget = loadTypeScript(new URL("../lib/coingecko/budget.ts", import.meta.url));

test("the per-instance budget allows a fixed number of upstream calls a minute", () => {
  let nowMs = 0;
  const allow = budget.localBudget(2, () => nowMs);
  assert.deepEqual([allow(), allow(), allow()], [true, true, false]);
  nowMs += 60_000;
  assert.equal(allow(), true);
});

test("the shared daily budget counts in Upstash and fails open", async () => {
  let count = 0;
  let down = false;
  const bodies = [];
  const fetcher = async (_url, init) => {
    if (down) throw new Error("offline");
    bodies.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ result: ++count }));
  };
  const shared = budget.upstashDailyBudget("https://redis", "t", 2, fetcher, () => 86_400_000 * 3);
  assert.deepEqual([await shared(), await shared(), await shared()], [true, true, false]);
  assert.equal(bodies[0][3], "outcomia:coingecko:3");
  down = true;
  assert.equal(await shared(), null);
  const combined = budget.upstreamBudget(() => true, shared);
  assert.equal(await combined(), true, "a Redis outage leaves only the local cap");
  down = false;
  assert.equal(await combined(), false, "over the daily budget");
  assert.equal(await budget.upstreamBudget(() => false, shared)(), false);
});

test("over budget, a cache miss is unavailable and nothing reaches CoinGecko", async () => {
  const { transport, calls } = fakeTransport([
    [/market_chart/, [200, { prices: [[OBS * 1000, 1]] }]],
  ]);
  let open = true;
  const cg = server.createCoinGecko({}, transport, () => OBS * 1000, async () => open);
  assert.equal((await cg.quote(coinRef.asset)).priceUsd, "1");
  open = false;
  assert.equal((await cg.quote(coinRef.asset)).priceUsd, "1", "a cache hit costs nothing");
  await assert.rejects(
    cg.quote({ kind: "coin", coinId: "bitcoin" }),
    (e) => e.name === "CoinGeckoUnavailable" && e.status === 429,
  );
  assert.equal(calls.length, 1);
});

const routes = loadTypeScript(new URL("../lib/coingecko/routes.ts", import.meta.url));
const req = (path, ip = "1.1.1.1") =>
  new Request(`https://app.test/api/market-data/${path}`, { headers: { "x-real-ip": ip } });
const stubClient = {
  search: async (q) => [{ q }],
  quote: async () => ({ priceUsd: "1", change24h: null, series: [], at: 1 }),
  settlement: async () => ({ status: "settled", point: { timestamp: OBS, priceUsd: "1" } }),
  history: async (source) => (source.coinId === "unlisted" ? null : [[OBS, 1]]),
};
const allowAll = () => true;

test("routes validate every parameter before calling CoinGecko", async () => {
  const bad = [
    ["search", "search?q=a"],
    ["search", `search?q=${"x".repeat(65)}`],
    ["quote", "quote?coin=../../secrets"],
    ["quote", "quote?token=abc&pool=def"],
    ["settlement", `settlement?coin=solana&at=${OBS + 1}`],
    ["settlement", "settlement?coin=solana"],
    ["history", "history?coin=Bad_Id"],
    ["history", "history?token=abc&pool=def"],
  ];
  for (const [kind, path] of bad)
    assert.equal((await routes.handleMarketData(kind, req(path), stubClient, allowAll)).status, 400, path);
  const ok = await routes.handleMarketData("settlement", req(`settlement?coin=solana&at=${OBS}`), stubClient, allowAll);
  assert.equal(ok.status, 200);
  assert.match(ok.headers.get("cache-control"), /s-maxage=86400/);
  const pool = await routes.handleMarketData("quote", req(`quote?token=${BONK}&pool=${POOL}`), stubClient, allowAll);
  assert.equal(pool.status, 200);
  const past = await routes.handleMarketData("history", req("history?coin=solana"), stubClient, allowAll);
  assert.equal(past.status, 200);
  assert.match(past.headers.get("cache-control"), /s-maxage=21600/);
  assert.deepEqual(await past.json(), { series: [[OBS, 1]] });
  assert.equal((await routes.handleMarketData("history", req("history?coin=unlisted"), stubClient, allowAll)).status, 404);
});

test("CoinGecko outages become a 503 with a readable message", async () => {
  const down = { ...stubClient, quote: async () => { throw Object.assign(new Error("x"), { name: "CoinGeckoUnavailable" }); } };
  const res = await routes.handleMarketData("quote", req("quote?coin=solana"), down, allowAll);
  assert.equal(res.status, 503);
  assert.match((await res.json()).error, /unavailable/);
});

test("each client gets 30 requests per 10 seconds", () => {
  let now = 0;
  const allow = routes.createLimiter(() => now);
  for (let i = 0; i < 30; i++) assert.ok(allow(req("quote?coin=solana")));
  assert.equal(allow(req("quote?coin=solana")), false);
  assert.ok(allow(req("quote?coin=solana", "2.2.2.2")), "other clients unaffected");
  now = 10_000;
  assert.ok(allow(req("quote?coin=solana")));
});

const builder = loadTypeScript(new URL("../lib/coingecko/builder.ts", import.meta.url));
const rulesDraft = loadTypeScript(new URL("../lib/prediction-rules-draft.ts", import.meta.url));

test("builder defaults: a round strike and the next whole UTC day", () => {
  assert.equal(builder.defaultStrike("66.26259404176976"), "66.3");
  assert.equal(builder.defaultStrike("0.0000020857215"), "0.00000209");
  assert.equal(builder.defaultStrike("97234.5"), "97200");
  assert.equal(builder.defaultObservationDate(OBS - 3600), "2027-01-01");
  assert.equal(builder.observationFrom("2026-12-31", 0), OBS);
  assert.equal(builder.observationFrom("2026-12-31", 24), null);
  assert.equal(builder.observationFrom("31/12/2026", 0), null);
});

test("builder rejects bad strikes and near or past observation times", () => {
  const now = OBS - 3 * 3600;
  const asset = coinRef.asset;
  assert.equal(builder.buildPriceReference(asset, "above", "1,000", OBS, now).ok, false);
  assert.equal(builder.buildPriceReference(asset, "above", "0", OBS, now).ok, false);
  assert.equal(builder.buildPriceReference(asset, "above", "150", null, now).ok, false);
  assert.equal(builder.buildPriceReference(asset, "above", "150", OBS, OBS - 3600).ok, false);
  const built = builder.buildPriceReference(asset, "above", " 150 ", OBS, now);
  assert.deepEqual(plain(built.reference), coinRef);
});

test("generated terms survive the real rules serializer and read back", () => {
  const start = { ...rulesDraft.initialPredictionRulesDraft(), fallbackResolver: "x", additionalRules: [
    { id: "a", key: "note", value: "keep me", type: "text" },
    { id: "b", key: "priceReference", value: "{}", type: "json" },
  ] };
  const { name, draft } = builder.applyPriceTerms(start, coinRef);
  assert.equal(name, "SOL above $150 on 31 Dec 2026 00:00 UTC");
  assert.equal(draft.additionalRules.length, 2, "old reference replaced, other rules kept");
  const doc = JSON.parse(rulesDraft.serializePredictionRulesDraft(draft, "Creator111"));
  assert.deepEqual(plain(ref.priceReferenceFromRules(doc)), coinRef);
  assert.equal(doc.closeTimestamp, OBS - 3600);
  assert.equal(doc.earliestResolutionTimestamp, OBS + 900);
  assert.equal(doc.resolutionDelaySeconds, 900, "15-minute review, so it can be final within the hour");
  assert.equal(doc.additionalRules.note, "keep me");
  assert.match(doc.resolutionRules.yesCriteria, /strictly above 150 USD/);
});

test("market names stay printable ASCII for non-ASCII tickers", () => {
  const name = ref.priceMarketName({ ...coinRef, asset: { ...coinRef.asset, symbol: "狗狗" } });
  assert.equal(name, "TOKEN above $150 on 31 Dec 2026 00:00 UTC");
  const mixed = ref.priceMarketName({ ...coinRef, asset: { ...coinRef.asset, symbol: "é$wif" } });
  assert.ok(mixed.startsWith("$WIF above"));
});
