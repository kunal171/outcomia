// Trending: scoring, view buckets, sparklines and tags.
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadTypeScript } from "./support/typescript.mjs";
const m = loadTypeScript(new URL("../lib/trending.ts", import.meta.url));

const row = (market, volume, traders, trades, views = 0, decimals = 6) => ({
  market,
  kind: "BINARY",
  title: market,
  mint: "Mint1111111111111111111111111111111111111",
  symbol: "tUSDC",
  decimals,
  volume: String(volume * 10 ** decimals),
  trades,
  traders,
  views,
});

test("ranks by weighted activity and gives the leader heat 100", () => {
  const ranked = m.rankTrending([
    row("quiet", 5, 1, 1),
    row("busy", 400, 9, 30, 12),
    row("whale", 900, 1, 1),
  ]);
  assert.deepEqual(
    ranked.map((r) => r.market),
    ["busy", "whale", "quiet"],
  );
  assert.equal(ranked[0].rank, 1);
  assert.equal(ranked[0].heat, 100);
  assert.ok(ranked[1].heat < 100 && ranked[2].heat < ranked[1].heat);
});

test("many traders beat one whale moving the same size", () => {
  const ranked = m.rankTrending([
    row("whale", 100, 1, 1),
    row("crowd", 100, 8, 8),
  ]);
  assert.equal(ranked[0].market, "crowd");
});

test("drops markets with no activity and keeps ties stable", () => {
  const ranked = m.rankTrending([
    row("b", 10, 1, 1),
    row("a", 10, 1, 1),
    row("idle", 0, 0, 0),
  ]);
  assert.deepEqual(
    ranked.map((r) => r.market),
    ["a", "b"],
  );
  assert.equal(m.rankTrending([]).length, 0);
});

test("compares volume in whole tokens across decimals", () => {
  const ranked = m.rankTrending([
    row("six", 50, 1, 1, 0, 6),
    row("nine", 60, 1, 1, 0, 9),
  ]);
  assert.equal(ranked[0].market, "nine");
});

test("adds views and keeps the first copy of a market", () => {
  const rows = m.withViews(
    [
      row("x", 1, 1, 1),
      { ...row("x", 2, 2, 2), mint: "Other" },
      row("y", 1, 1, 1),
    ],
    new Map([["x", 7]]),
  );
  assert.equal(rows.length, 2);
  assert.equal(rows[0].views, 7);
  assert.equal(rows[0].volume, String(10 ** 6));
  assert.equal(rows[1].views, 0);
});

test("view buckets cover the window", () => {
  const now = Date.UTC(2026, 11, 6, 15, 30);
  const hours = m.viewBuckets("24h", now);
  assert.equal(hours.length, 24);
  assert.equal(hours[0], `h${Math.floor(now / 3_600_000)}`);
  assert.equal(m.viewBuckets("7d", now).length, 7);
  assert.deepEqual(
    [...m.currentBuckets(now)],
    [hours[0], `d${Math.floor(now / 86_400_000)}`],
  );
});

test("sparkline carries the last close forward", () => {
  const closes = [
    { time: 50, value: 0.4 },
    { time: 210, value: 0.6 },
    { time: 120, value: 0.5 },
  ];
  assert.deepEqual(
    [...m.sparkline(closes, 100, 400, 100)],
    [0.4, 0.5, 0.6, 0.6],
  );
  assert.deepEqual([...m.sparkline([], 0, 100, 10)], []);
  assert.deepEqual(
    [...m.sparkline([{ time: 250, value: 0.7 }], 100, 300, 100)],
    [0.7],
  );
});

test("accepts base58 addresses only", () => {
  assert.ok(m.isAddress("5kF4a1oYUFoFcH5BoarfSMwrUPGy6y1TXTPuTFJBRbvM"));
  for (const bad of ["", "0OIl", "x".repeat(60), 42, null, "abc def"])
    assert.equal(m.isAddress(bad), false);
});

test("tags the one thing that stands out", () => {
  const rows = [row("a", 10, 9, 3), row("b", 90, 2, 3, 40), row("c", 5, 1, 1)];
  assert.equal(m.trendingReason({ ...rows[2], change: -6 }, rows), "moving");
  assert.equal(m.trendingReason(rows[0], rows), "crowd");
  assert.equal(m.trendingReason(rows[1], rows), "watched");
  assert.equal(m.trendingReason(rows[2], rows), null);
  assert.equal(m.trendingReason(rows[0], [rows[0]]), null);
  const volumeOnly = [row("v", 90, 2, 3), row("w", 10, 2, 3)];
  assert.equal(m.trendingReason(volumeOnly[0], volumeOnly), "volume");
});
