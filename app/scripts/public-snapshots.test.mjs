import assert from "node:assert/strict";
import { test } from "node:test";
import { loadTypeScript } from "./support/typescript.mjs";

const { loadPublicSnapshot } = loadTypeScript(
  new URL("../lib/graphql/public-snapshot-cache.ts", import.meta.url),
);
const { parsePublicProfileId } = loadTypeScript(
  new URL("../lib/graphql/public-indexer.ts", import.meta.url),
);
const policy = { freshSeconds: 60, keepSeconds: 900, cacheable: (data) => data !== null };
const forceStale = { ...policy, freshSeconds: 0 };
const plain = (value) => JSON.parse(JSON.stringify(value));

test("concurrent cold reads share a refresh and fresh data skips the indexer", async () => {
  let reads = 0;
  const read = async () => ++reads;
  const background = () => assert.fail("Fresh reads do not schedule refreshes");
  const one = loadPublicSnapshot("fresh-test", policy, read, background);
  const two = loadPublicSnapshot("fresh-test", policy, read, background);
  assert.equal((await one).data, 1);
  assert.equal((await two).data, 1);
  assert.equal((await loadPublicSnapshot("fresh-test", policy, read, background)).data, 1);
  assert.equal(reads, 1);
});

test("a failed revalidation preserves the old timestamp and the next success replaces it", async () => {
  let refresh;
  const background = (work) => { refresh = work; };
  const original = await loadPublicSnapshot("outage-test", policy, async () => 10, background);
  const read = async () => { throw new Error("offline"); };
  const duringOutage = await loadPublicSnapshot("outage-test", forceStale, read, background);
  assert.deepEqual(plain(duringOutage), { ...original, stale: true });

  await refresh();
  assert.equal((await loadPublicSnapshot("outage-test", forceStale, async () => 20, background)).data, 10);
  await refresh();
  assert.equal((await loadPublicSnapshot("outage-test", policy, read, background)).data, 20);
});

test("a missing profile invalidates an old snapshot without caching the miss", async () => {
  let refresh;
  const background = (work) => { refresh = work; };
  await loadPublicSnapshot("missing-test", policy, async () => "old", background);
  await loadPublicSnapshot("missing-test", forceStale, async () => null, background);
  await refresh();
  const current = await loadPublicSnapshot("missing-test", policy, async () => "new", background);
  assert.equal(current.data, "new");
});

test("an expired snapshot cannot mask a failed cold read", async () => {
  const key = "expired-test";
  const background = () => assert.fail("Expired entries cannot schedule a refresh");
  await loadPublicSnapshot(key, policy, async () => "old", background);
  await assert.rejects(loadPublicSnapshot(
    key, { ...forceStale, keepSeconds: 0 }, async () => { throw new Error("offline"); }, background,
  ), /offline/);
});

test("public profile identifiers are normalized and unrelated input is rejected", () => {
  const wallet = "11111111111111111111111111111111";
  assert.deepEqual(plain(parsePublicProfileId(wallet)), { key: `wallet:${wallet}`, lookup: { wallet } });
  assert.deepEqual(plain(parsePublicProfileId(" Trader_1 ")), {
    key: "username:trader_1", lookup: { username: "trader_1" },
  });
  assert.equal(parsePublicProfileId("a".repeat(256)), null);
  assert.equal(parsePublicProfileId("my/profile"), null);
});
