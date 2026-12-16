// Combined P&L: exact USD conversion, Pyth parsing and price sources.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  atomsToUsd8,
  combinePnl,
  formatUsd8,
  parseHermes,
  pythDecimal,
} from "../lib/prices/usd.ts";
import { loadTypeScript } from "./support/typescript.mjs";

const load = (path) => loadTypeScript(new URL(`../lib/${path}.ts`, import.meta.url));
const { priceSources, DEFAULT_PRICE_SOURCES, PYTH_FEEDS } = load("prices/sources");
const { usdPrices } = load("prices/server");
const { createCoinGecko } = load("coingecko/server");
const { pythPriceAccount, PYTH_RECEIVER_ID } = load("pyth");
const SOL = "solana:So11111111111111111111111111111111111111112";
const BTC = "solana:FggaZG7eJ5tpr2vmpNMbMCHkWkcw9n2Nhmf54g3wQwGk";
const USDC = "solana:EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const TEST_USDC = "solana:FUU2RPtv519UtUD2apwBRUM8BT2x2Kew71AxRRLMCAbd";
const NOW = 1000;


test("Pyth prices are exact decimals", () => {
  assert.equal(pythDecimal("14250000000", -8), "142.5");
  assert.equal(pythDecimal("5", -3), "0.005");
  assert.equal(pythDecimal("12", 2), "1200");
  const now = 1_000_000;
  const prices = parseHermes(
    {
      parsed: [
        {
          id: PYTH_FEEDS.SOL.slice(2),
          price: { price: "14250000000", expo: -8, publish_time: now - 10 },
        },
        {
          id: PYTH_FEEDS.BTC.slice(2),
          price: { price: "100", expo: -2, publish_time: now - 1000 },
        },
      ],
    },
    now,
  );
  assert.deepEqual(Object.keys(prices), [PYTH_FEEDS.SOL], "stale prices are dropped");
  assert.equal(prices[PYTH_FEEDS.SOL].usd, "142.5");
});

test("USD conversion is exact and rounds to cents", () => {
  // 1.5 SOL (9 decimals) at 142.5 = 213.75
  assert.equal(formatUsd8(atomsToUsd8("1500000000", 9, "142.5")), "213.75");
  assert.equal(formatUsd8(atomsToUsd8("-2500000", 6, "1")), "-2.50");
  assert.equal(formatUsd8(BigInt(-400000)), "0.00");
  assert.equal(formatUsd8(BigInt(500000)), "0.01");
});

test("totals add priced assets and list unpriced ones", () => {
  const rows = [
    {
      chain: "solana",
      asset: "solana:usdc",
      label: "USDC",
      decimals: 6,
      realized: "10000000",
      unrealized: "-2500000",
    },
    {
      chain: "solana",
      asset: "solana:sol",
      label: "SOL",
      decimals: 9,
      realized: "1000000000",
      unrealized: "0",
    },
    {
      chain: "canton",
      asset: "canton:CC",
      label: "CC",
      decimals: 10,
      realized: "5",
      unrealized: "0",
    },
  ];
  const result = combinePnl(rows, {
    "solana:usdc": { usd: "1", source: "fixed" },
    "solana:sol": { usd: "142.5", source: "pyth" },
  });
  assert.equal(result.totalUsd, "150.00");
  assert.deepEqual(
    result.priced.map((r) => r.usd),
    ["7.50", "142.50"],
  );
  assert.deepEqual(
    result.unpriced.map((r) => r.label),
    ["CC"],
  );
});

test("price source overrides are validated", () => {
  assert.equal(priceSources(undefined), DEFAULT_PRICE_SOURCES);
  const merged = priceSources(
    JSON.stringify({
      "canton:CC": { coingecko: "canton", pyth: "0x" + "a".repeat(64) },
      [SOL]: { pyth: "0x" + "b".repeat(64) },
      "canton:old": { pyth: "0x" + "c".repeat(64) },
      "canton:bad-coin": { coingecko: "../coins" },
      "canton:bad": { pyth: "nope" },
      "elsewhere:x": { fixed: "1" },
    }),
  );
  assert.equal(merged["canton:CC"].coingecko, "canton");
  assert.equal(merged["canton:CC"].pyth, "0x" + "a".repeat(64));
  assert.equal(merged[SOL].coingecko, "solana");
  assert.equal(merged[SOL].pyth, "0x" + "b".repeat(64));
  assert.equal(merged["canton:old"].pyth, "0x" + "c".repeat(64));
  assert.equal(merged["canton:bad-coin"], undefined);
  assert.equal(merged["canton:bad"], undefined);
  assert.equal(merged["elsewhere:x"], undefined);
  assert.equal(priceSources("{not json"), DEFAULT_PRICE_SOURCES);
});

test("CoinGecko provides the first USD price and batches and caches the active coin IDs", async () => {
  let upstreamCalls = 0;
  const env = { COINGECKO_API_PLAN: "demo", COINGECKO_API_KEY: "cg-test", PYTH_API_KEY: "pyth-test" };
  const transport = async (input, init) => {
    upstreamCalls += 1;
    const url = new URL(input);
    assert.equal(url.hostname, "api.coingecko.com");
    assert.equal(url.pathname, "/api/v3/simple/price");
    assert.equal(url.searchParams.get("ids"), "bitcoin,solana,usd-coin");
    assert.equal(url.searchParams.get("include_last_updated_at"), "true");
    assert.equal(init.headers["x-cg-demo-api-key"], "cg-test");
    return Response.json({
      solana: { usd: 142.5, last_updated_at: NOW - 1 },
      bitcoin: { usd: 47213.12, last_updated_at: NOW - 8 },
      "usd-coin": { usd: 0.998, last_updated_at: NOW - 1 },
    });
  };
  const client = createCoinGecko(env, transport, () => NOW * 1000);
  const result = await usdPrices(env, client, transport, NOW);
  await usdPrices(env, client, transport, NOW);
  assert.equal(upstreamCalls, 1, "fresh CoinGecko quotes must avoid every Pyth request");
  assert.equal(result.prices[SOL].source, "coingecko");
  assert.equal(result.prices[SOL].usd, "142.5");
  assert.equal(result.prices[BTC].usd, "47213.12");
  assert.equal(result.prices[USDC].usd, "0.998");
  assert.equal(result.prices[TEST_USDC].usd, "1");
  assert.equal(result.prices[TEST_USDC].source, "fixed");
  assert.equal(result.unavailable.length, 0);
});

test("a partial CoinGecko response only requests Pyth feeds missing a fresh price", async () => {
  const env = { PYTH_API_KEY: "k" };
  const hosts = [];
  const transport = async (input, init) => {
    const url = new URL(input);
    hosts.push(url.hostname);
    if (url.hostname === "api.coingecko.com")
      return Response.json({
        solana: { usd: 142.5, last_updated_at: NOW - 1 },
        bitcoin: { usd: 45000, last_updated_at: NOW - 301 },
      });
    assert.equal(url.hostname, "hermes.pyth.network");
    assert.equal(init.headers.authorization, "Bearer k");
    assert.deepEqual(url.searchParams.getAll("ids[]"), [PYTH_FEEDS.USDC, PYTH_FEEDS.BTC]);
    return Response.json({ parsed: [
      { id: PYTH_FEEDS.BTC, price: { price: "4700050000000", expo: -8, publish_time: NOW } },
      { id: PYTH_FEEDS.USDC, price: { price: "9999", expo: -4, publish_time: NOW } },
      // A valid Pyth update for SOL cannot override the CoinGecko price.
      { id: PYTH_FEEDS.SOL, price: { price: "100", expo: 0, publish_time: NOW } },
    ] });
  };
  const result = await usdPrices(env, createCoinGecko(env, transport), transport, NOW);
  assert.deepEqual(hosts, ["api.coingecko.com", "hermes.pyth.network"]);
  assert.equal(result.prices[SOL].usd, "142.5");
  assert.equal(result.prices[SOL].source, "coingecko");
  assert.equal(result.prices[BTC].usd, "47000.5");
  assert.equal(result.prices[BTC].source, "pyth");
  assert.equal(result.prices[USDC].usd, "0.9999");
  assert.equal(result.unavailable.length, 0);
});

function account(feed, options = {}) {
  const data = Buffer.alloc(134);
  data.write("22f123639d7ef4cd", 0, "hex");
  data[40] = options.verification ?? 1;
  data.write(feed.slice(2), 41, "hex");
  data.writeBigInt64LE(options.price ?? 14250000000n, 73);
  data.writeInt32LE(-8, 89);
  data.writeBigInt64LE(BigInt(options.publishTime ?? NOW), 93);
  return { owner: options.owner ?? PYTH_RECEIVER_ID.toBase58(), data: [data.toString("base64"), "base64"] };
}

test("without a Hermes key the Pyth fallback reads only verified fresh mainnet accounts", async () => {
  const hosts = [];
  let rateLimited = true;
  const transport = async (input, init) => {
    const url = new URL(input);
    hosts.push(url.hostname);
    if (url.hostname === "api.coingecko.com") {
      return rateLimited ? new Response("", { status: 429 }) : Response.json({
        solana: { usd: 144, last_updated_at: NOW },
        bitcoin: { usd: 47001, last_updated_at: NOW },
        "usd-coin": { usd: 0.99, last_updated_at: NOW },
      });
    }
    assert.equal(url.hostname, "api.mainnet-beta.solana.com");
    const request = JSON.parse(init.body);
    assert.equal(request.method, "getMultipleAccounts");
    assert.deepEqual(
      request.params[0],
      [PYTH_FEEDS.SOL, PYTH_FEEDS.USDC, PYTH_FEEDS.BTC].map((id) => pythPriceAccount(id.slice(2)).toBase58()),
    );
    return Response.json({ result: { value: [
      account(PYTH_FEEDS.SOL),
      account(PYTH_FEEDS.USDC, { publishTime: NOW - 400 }),
      account(PYTH_FEEDS.USDC),
    ] } });
  };
  const client = createCoinGecko({}, transport);
  const result = await usdPrices({}, client, transport, NOW);
  assert.deepEqual(hosts, ["api.coingecko.com", "api.mainnet-beta.solana.com"]);
  assert.equal(result.prices[SOL].source, "pyth");
  assert.equal(result.prices[SOL].usd, "142.5");
  assert.equal(result.prices[TEST_USDC].source, "fixed");
  assert.deepEqual(Array.from(result.unavailable), [USDC, BTC]);

  rateLimited = false;
  const recovered = await usdPrices({}, client, transport, NOW);
  assert.equal(recovered.prices[SOL].source, "coingecko");
  assert.equal(recovered.prices[SOL].usd, "144");
  assert.equal(recovered.unavailable.length, 0);
  assert.deepEqual(hosts, ["api.coingecko.com", "api.mainnet-beta.solana.com", "api.coingecko.com"]);
});

test("provider failures keep configured fixed prices and expose assets without a quote", async () => {
  const transport = async () => new Response("", { status: 503 });
  const result = await usdPrices({}, createCoinGecko({}, transport), transport, NOW);
  assert.equal(result.prices["canton:test-USD"].usd, "1");
  assert.deepEqual(Array.from(result.unavailable), [SOL, USDC, BTC]);
});
