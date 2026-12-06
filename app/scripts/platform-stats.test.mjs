// Platform stats: daily series, axis ceilings and shares.
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadTypeScript } from "./support/typescript.mjs";
const m = loadTypeScript(new URL("../lib/platform-stats.ts", import.meta.url));
const DAY = 86_400;

test("fills every day of the window, oldest first, for one mint", () => {
  const now = Date.UTC(2026, 11, 6, 15);
  const today = Math.floor(now / 1000 / DAY) * DAY;
  const daily = [
    { day: today, mint: "A", volume: "2500000", trades: 3, traders: 2 },
    {
      day: today - 2 * DAY,
      mint: "A",
      volume: "1000000",
      trades: 1,
      traders: 2,
    },
    { day: today, mint: "B", volume: "9", trades: 9, traders: 9 },
    { day: today - 40 * DAY, mint: "A", volume: "5", trades: 5, traders: 5 },
  ];
  const series = [...m.dailySeries(daily, "A", 6, 30, now)];
  assert.equal(series.length, 30);
  assert.equal(series[29].day, today);
  assert.equal(series[0].day, today - 29 * DAY);
  assert.deepEqual(
    { ...series[29] },
    { day: today, volume: 2.5, trades: 3, traders: 2 },
  );
  assert.equal(series[27].volume, 1);
  assert.equal(series[28].trades, 0);
  assert.equal(
    series.reduce((n, p) => n + p.trades, 0),
    4,
  );
});

test("axis ceilings are 1, 2 or 5 times a power of ten", () => {
  for (const [value, ceiling] of [
    [0, 1],
    [0.3, 0.5],
    [1, 1],
    [7, 10],
    [12, 20],
    [480, 500],
    [8155, 10000],
  ])
    assert.equal(m.niceCeiling(value), ceiling, String(value));
});

test("shares round and never divide by zero", () => {
  assert.equal(m.percent(1, 3), 33);
  assert.equal(m.percent(2, 3), 67);
  assert.equal(m.percent(5, 0), 0);
  assert.equal(m.tokens("1500000", 6), 1.5);
  assert.equal(m.tokens("12", null), 12);
  assert.equal(m.tokens("x", 6), 0);
});
