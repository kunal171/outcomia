// Optional indexer queries: use the new batch query when the deployed indexer
// has it, otherwise fall back and stop asking for a while.
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadTypeScript } from "./support/typescript.mjs";
const m = loadTypeScript(new URL("../lib/optional-query.ts", import.meta.url));

function clock(start = 0) {
  let now = start;
  return { now: () => now, advance: (ms) => (now += ms) };
}

test("a working batch query is used and the fallback never runs", async () => {
  const c = clock();
  const run = m.createOptionalQuery(60_000, c.now);
  let fallbacks = 0;
  const out = await run(async () => "batch", async () => (fallbacks++, "old"));
  assert.equal(out, "batch");
  assert.equal(fallbacks, 0);
});

test("any batch failure falls back to the old reads", async () => {
  const run = m.createOptionalQuery(60_000, clock().now);
  const out = await run(
    async () => {
      throw new Error('Cannot query field "sharedBookSnapshot"');
    },
    async () => "old",
  );
  assert.equal(out, "old");
});

test("after a failure the batch query is skipped until the cooldown ends", async () => {
  const c = clock();
  const run = m.createOptionalQuery(60_000, c.now);
  let tries = 0;
  const batch = async () => {
    tries++;
    throw new Error("unsupported");
  };
  await run(batch, async () => "old");
  await run(batch, async () => "old");
  assert.equal(tries, 1, "second call skips the batch query");
  c.advance(60_000);
  await run(batch, async () => "old");
  assert.equal(tries, 2, "retried once the cooldown has passed");
});

test("a fallback failure is the caller's error", async () => {
  const run = m.createOptionalQuery(60_000, clock().now);
  await assert.rejects(
    run(
      async () => {
        throw new Error("batch down");
      },
      async () => {
        throw new Error("rpc down");
      },
    ),
    /rpc down/,
  );
});

test("an aborted read is not treated as an unsupported query", async () => {
  const c = clock();
  const run = m.createOptionalQuery(60_000, c.now);
  let tries = 0;
  const abort = Object.assign(new Error("aborted"), { name: "AbortError" });
  await assert.rejects(
    run(async () => {
      tries++;
      throw abort;
    }, async () => "old"),
    /aborted/,
  );
  await run(async () => (tries++, "batch"), async () => "old");
  assert.equal(tries, 2, "no cooldown after an abort");
});
