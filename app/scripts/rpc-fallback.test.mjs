import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { loadTypeScript } from "./support/typescript.mjs";

const { fallbackFetch } = loadTypeScript(
  new URL("../lib/rpc-config.ts", import.meta.url),
);

/** A local JSON-RPC endpoint answering `status`, counting its requests. */
async function endpoint(status) {
  const hits = { count: 0 };
  const server = http.createServer((req, res) => {
    hits.count++;
    req.resume();
    req.on("end", () => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify({ jsonrpc: "2.0", id: 1, result: status }));
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return {
    url: `http://127.0.0.1:${server.address().port}/`,
    hits,
    close: () => new Promise((r) => server.close(r)),
  };
}
const body = (method) =>
  JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: [] });
const post = (f, url, method) =>
  f(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: body(method),
  });

test("no backup, no wrapper", () => {
  assert.equal(fallbackFetch(null), undefined);
});

test("a read the primary refuses, fails or cannot answer goes to the backup", async () => {
  const backup = await endpoint(200);
  const f = fallbackFetch(backup.url);
  for (const status of [429, 401, 503]) {
    const primary = await endpoint(status);
    const r = await post(f, primary.url, "getSlot");
    assert.equal((await r.json()).result, 200);
    assert.equal(primary.hits.count, 1);
    await primary.close();
  }
  // No answer at all: a closed port.
  const gone = await endpoint(200);
  await gone.close();
  assert.equal((await (await post(f, gone.url, "getSlot")).json()).result, 200);
  assert.equal(backup.hits.count, 4);
  await backup.close();
});

test("a signed transaction moves only when the primary refused it", async () => {
  const backup = await endpoint(200);
  const f = fallbackFetch(backup.url);
  const failing = await endpoint(503);
  const r = await post(f, failing.url, "sendTransaction");
  assert.equal(r.status, 503);
  assert.equal(backup.hits.count, 0);
  const gone = await endpoint(200);
  await gone.close();
  await assert.rejects(post(f, gone.url, "sendTransaction"));
  assert.equal(backup.hits.count, 0);
  const limited = await endpoint(429);
  assert.equal((await post(f, limited.url, "sendTransaction")).status, 200);
  assert.equal(backup.hits.count, 1);
  // A healthy primary is used as is.
  const healthy = await endpoint(200);
  await post(f, healthy.url, "getSlot");
  assert.equal(healthy.hits.count, 1);
  assert.equal(backup.hits.count, 1);
  await Promise.all([backup, failing, limited, healthy].map((e) => e.close()));
});
