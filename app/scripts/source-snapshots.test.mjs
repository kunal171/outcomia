/** Source records use a fake transport and a temporary folder. */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { sourceRecorder } from "./support/source-snapshots.mjs";
import { loadTypeScript } from "./support/typescript.mjs";

const sha = (text) => crypto.createHash("sha256").update(text).digest("hex");
const folder = () => fs.mkdtempSync(path.join(os.tmpdir(), "sources-"));

test("responses are recorded by hash and kept locally; the caller still reads them", async () => {
  const dir = folder();
  const recorder = sourceRecorder(dir, async () => new Response('{"p":1}'));
  const mark = recorder.count();
  const response = await recorder.fetch("https://api.example.com/price");
  assert.deepEqual(await response.json(), { p: 1 });
  const [record] = recorder.since(mark);
  assert.equal(record.url, "https://api.example.com/price");
  assert.equal(record.status, 200);
  assert.equal(record.sha256, sha('{"p":1}'));
  assert.equal(record.size, 7);
  assert.ok(!Number.isNaN(Date.parse(record.retrievedAt)));
  assert.equal(
    fs.readFileSync(path.join(dir, record.sha256), "utf8"),
    '{"p":1}',
  );
});

test("a failed snapshot is recorded with its error and no hash", async () => {
  const recorder = sourceRecorder(folder(), async () => {
    throw new TypeError("blocked");
  });
  const record = await recorder.snapshot("https://news.example.com/report");
  assert.equal(record.error, "blocked");
  assert.equal(record.sha256, undefined);
  const blocked = sourceRecorder(
    folder(),
    async () => new Response("denied", { status: 403 }),
  );
  const page = await blocked.snapshot("https://news.example.com/report");
  assert.equal(page.status, 403);
  assert.equal(page.sha256, sha("denied"));
});

test("marks stay valid after old records are dropped", async () => {
  const recorder = sourceRecorder(folder(), async () => new Response("x"));
  for (let i = 0; i < 1100; i++) await recorder.fetch(`https://e.com/${i}`);
  const mark = recorder.count();
  assert.equal(mark, 1100);
  await recorder.fetch("https://e.com/last");
  assert.deepEqual(
    recorder.since(mark).map((r) => r.url),
    ["https://e.com/last"],
  );
});

test("the price runner's settlement read is recorded without the API key", async () => {
  const server = loadTypeScript(
    new URL("../lib/coingecko/server.ts", import.meta.url),
  );
  const OBS = 1798675200;
  const body = JSON.stringify({ prices: [[OBS * 1000, 151]] });
  const recorder = sourceRecorder(folder(), async () => new Response(body));
  const mark = recorder.count();
  const settlement = await server
    .createCoinGecko(
      { COINGECKO_API_KEY: "secret" },
      recorder.fetch,
      () => (OBS + 900) * 1000,
    )
    .settlement({ kind: "coin", coinId: "solana", symbol: "sol" }, OBS);
  assert.equal(settlement.status, "settled");
  const records = recorder.since(mark);
  assert.equal(records.length, 1);
  assert.match(records[0].url, /market_chart\/range\?/);
  assert.doesNotMatch(JSON.stringify(records), /secret/);
  assert.equal(records[0].sha256, sha(body));
});
