// Batched account reads: one getMultipleAccounts-style load per 100 keys.
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadTypeScript } from "./support/typescript.mjs";
const m = loadTypeScript(new URL("../lib/batched-accounts.ts", import.meta.url));

const OWNER = { equals: (other) => other === OWNER, tag: "owner" };
const FOREIGN = { equals: (other) => other === FOREIGN, tag: "foreign" };
const key = (n) => ({ toBase58: () => `K${n}`, n });
const info = (n, owner = OWNER) => ({ owner, data: Buffer.from(`D${n}`) });
const decode = (data) => ({ decoded: data.toString() });
/** The module runs in its own realm; compare plain copies of its arrays. */
const plain = (value) => JSON.parse(JSON.stringify(value));

/** A loader that answers from a table and records every batch it was asked for. */
function loader(table) {
  const calls = [];
  const load = async (keys) => {
    calls.push(keys.map((k) => k.toBase58()));
    return keys.map((k) => (k.n in table ? table[k.n] : null));
  };
  return { load, calls };
}

test("chunk splits without mutating and keeps order", () => {
  const items = [1, 2, 3, 4, 5];
  assert.deepEqual(plain(m.chunk(items, 2)), [[1, 2], [3, 4], [5]]);
  assert.deepEqual(plain(m.chunk([], 3)), []);
  assert.deepEqual(items, [1, 2, 3, 4, 5]);
  assert.throws(() => m.chunk(items, 0), /at least 1/);
});

test("one load for up to 100 keys, two for 101, three for 250", async () => {
  for (const [count, batches] of [
    [100, 1],
    [101, 2],
    [250, 3],
  ]) {
    const keys = Array.from({ length: count }, (_, i) => key(i));
    const table = Object.fromEntries(keys.map((k) => [k.n, info(k.n)]));
    const { load, calls } = loader(table);
    const out = await m.fetchDecodedMany(load, decode, OWNER, keys);
    assert.equal(calls.length, batches);
    assert.ok(calls.every((batch) => batch.length <= 100));
    assert.deepEqual(
      out.map((value) => value.decoded),
      keys.map((k) => `D${k.n}`),
      "results follow key order across batches",
    );
  }
});

test("duplicate keys are loaded once and fanned back out", async () => {
  const keys = [key(1), key(2), key(1)];
  const { load, calls } = loader({ 1: info(1), 2: info(2) });
  const out = await m.fetchDecodedMany(load, decode, OWNER, keys);
  assert.deepEqual(plain(calls), [["K1", "K2"]]);
  assert.deepEqual(
    out.map((value) => value.decoded),
    ["D1", "D2", "D1"],
  );
});

test("missing accounts come back as null", async () => {
  const { load } = loader({ 1: info(1) });
  const out = await m.fetchDecodedMany(load, decode, OWNER, [key(1), key(2)]);
  assert.equal(out[1], null);
  assert.equal(out[0].decoded, "D1");
});

test("an account owned by another program is never decoded", async () => {
  const { load } = loader({ 1: info(1, FOREIGN) });
  await assert.rejects(
    m.fetchDecodedMany(load, decode, OWNER, [key(1)]),
    /K1 is not owned by the program/,
  );
});

test("a decode failure names the account", async () => {
  const { load } = loader({ 7: info(7) });
  const broken = () => {
    throw new Error("bad discriminator");
  };
  await assert.rejects(
    m.fetchDecodedMany(load, broken, OWNER, [key(7)]),
    /K7.*bad discriminator/,
  );
});

test("no keys means no load", async () => {
  const { load, calls } = loader({});
  assert.deepEqual(plain(await m.fetchDecodedMany(load, decode, OWNER, [])), []);
  assert.equal(calls.length, 0);
});

test("input keys are not mutated", async () => {
  const keys = [key(2), key(1)];
  const { load } = loader({ 1: info(1), 2: info(2) });
  await m.fetchDecodedMany(load, decode, OWNER, keys);
  assert.deepEqual(
    keys.map((k) => k.n),
    [2, 1],
  );
});
