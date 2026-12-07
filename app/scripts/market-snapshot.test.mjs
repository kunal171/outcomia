// Server-rendered market list: raw rows decoded on the client.
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadTypeScript } from "./support/typescript.mjs";
const m = loadTypeScript(new URL("../lib/market-snapshot.ts", import.meta.url));

const key = (id) => ({ id, toBase58: () => id, equals: (other) => other?.id === id });
const toKey = (id) => key(id);
const b64 = (text) => Buffer.from(text).toString("base64");
/** Fake decoders: the "bytes" are JSON so tests stay readable. */
const decodeMarket = (data) => JSON.parse(data.toString());
const decodeMetadata = (data) => {
  const value = JSON.parse(data.toString());
  return { ...value, market: key(value.market) };
};
const row = (address, market, metadata) => ({
  address,
  market: b64(JSON.stringify(market)),
  metadata: metadata === null ? null : b64(JSON.stringify(metadata)),
});
const decode = (snapshot, isPublic = () => true) =>
  m.decodeSnapshot(snapshot, { toKey, decodeMarket, decodeMetadata, isPublic });

test("rows decode in address order with their metadata", () => {
  const out = decode({
    at: 1,
    rows: [
      row("B", { marketId: 2 }, { market: "B", displayName: "Bee" }),
      row("A", { marketId: 1 }, null),
    ],
  });
  assert.deepEqual(
    out.map((r) => [r.address.toBase58(), r.market.marketId, r.metadata?.displayName ?? null]),
    [
      ["A", 1, null],
      ["B", 2, "Bee"],
    ],
  );
});

test("club markets are left out, like the client-side list", () => {
  const out = decode(
    {
      at: 1,
      rows: [row("A", { marketId: 1 }, null), row("C", { marketId: 9 }, null)],
    },
    (address, market) => market.marketId !== 9,
  );
  assert.deepEqual(out.map((r) => r.address.toBase58()), ["A"]);
});

test("metadata naming another market rejects the whole snapshot", () => {
  assert.equal(
    decode({ at: 1, rows: [row("A", { marketId: 1 }, { market: "Z", displayName: "x" })] }),
    null,
  );
});

test("an undecodable row rejects the whole snapshot", () => {
  assert.equal(
    decode({ at: 1, rows: [{ address: "A", market: b64("not json"), metadata: null }] }),
    null,
  );
});

test("a missing or malformed snapshot is null", () => {
  assert.equal(decode(null), null);
  assert.equal(decode(undefined), null);
  assert.equal(decode({ at: 1 }), null);
  assert.equal(decode({ at: 1, rows: "nope" }), null);
});

test("an empty market list is a valid snapshot", () => {
  assert.equal(decode({ at: 1, rows: [] }).length, 0);
});
test("GameDay live markets come with the snapshot; anything else reads as none", () => {
  assert.deepEqual([...m.snapshotLiveMarkets({ at: 1, rows: [], live: ["A", "B"] })], ["A", "B"]);
  assert.deepEqual([...m.snapshotLiveMarkets({ at: 1, rows: [] })], []);
  assert.deepEqual([...m.snapshotLiveMarkets({ at: 1, rows: [], live: "A" })], []);
  assert.deepEqual([...m.snapshotLiveMarkets({ at: 1, rows: [], live: [1] })], []);
  assert.deepEqual([...m.snapshotLiveMarkets(null)], []);
});
