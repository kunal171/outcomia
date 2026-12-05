import { test } from "node:test";
import assert from "node:assert/strict";
import { loadTypeScript } from "./support/typescript.mjs";

const r = loadTypeScript(new URL("../lib/market-results.ts", import.meta.url));
const plain = (v) =>
  JSON.parse(
    JSON.stringify(v, (_, x) => (typeof x === "bigint" ? x.toString() : x)),
  );
const P = 1_000_000n;

test("payouts per outcome: binary, multi-outcome winner shapes and Invalid", () => {
  assert.deepEqual(plain(r.outcomePayouts({ yes: {} }, 2, P)), [
    "1000000",
    "0",
  ]);
  assert.deepEqual(plain(r.outcomePayouts({ no: {} }, 2, P)), ["0", "1000000"]);
  assert.deepEqual(plain(r.outcomePayouts({ invalid: {} }, 2, P)), [
    "500000",
    "500000",
  ]);
  // Invalid rounds down like the program: 1,000,000 / 3.
  assert.deepEqual(plain(r.outcomePayouts({ invalid: {} }, 3, P)), [
    "333333",
    "333333",
    "333333",
  ]);
  for (const winner of [[[2]], [2], { 0: [2] }, 2])
    assert.deepEqual(
      plain(r.outcomePayouts({ winner }, 4, P)),
      ["0", "0", "1000000", "0"],
      JSON.stringify(winner),
    );
  assert.equal(r.outcomePayouts({ winner: [[9]] }, 4, P), null, "out of range");
  assert.equal(r.outcomePayouts({ something: {} }, 2, P), null);
});

test("a trader's result is net cash plus contracts times payout", () => {
  const payouts = r.outcomePayouts({ winner: [[0]] }, 4, P);
  // Paid 24.22 in, holds 41 of the winner and 57 of a loser.
  const holdings = [
    { outcome: "0", contracts: "41" },
    { outcome: "1", contracts: "57" },
  ];
  const result = r.traderResult(holdings, "-24220000", payouts);
  assert.equal(result.payout, 41_000_000n);
  assert.equal(result.net, 41_000_000n - 24_220_000n);
  // A loser keeps only their net cash.
  assert.equal(
    r.traderResult([{ outcome: "3", contracts: "39" }], "-6330000", payouts)
      .net,
    -6_330_000n,
  );
  // Without net cash (an older indexer) only the payout is known.
  assert.equal(r.traderResult(holdings, null, payouts).net, null);
  assert.equal(r.traderResult(holdings, null, payouts).payout, 41_000_000n);
  // Bad rows are ignored rather than throwing.
  assert.equal(
    r.traderResult([{ outcome: "x", contracts: "5" }], "oops", payouts).net,
    0n,
  );
});

test("marketResult prefers the final outcome and names it", () => {
  const labels = ["Below 100k", "100k-149k", "150k-199k", "200k or more"];
  const proposed = plain(r.marketResult(null, { winner: [[0]] }, labels, P));
  assert.deepEqual(proposed, {
    final: false,
    label: "Below 100k",
    payouts: ["1000000", "0", "0", "0"],
  });
  const final = plain(
    r.marketResult({ invalid: {} }, { winner: [[0]] }, labels, P),
  );
  assert.equal(final.final, true);
  assert.equal(final.label, "Invalid");
  assert.equal(
    plain(r.marketResult(null, { yes: {} }, ["YES", "NO"], P)).label,
    "YES",
  );
  assert.equal(r.marketResult(null, null, labels, P), null, "no result yet");
});
