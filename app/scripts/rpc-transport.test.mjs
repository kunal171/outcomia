// Browser RPC transport: per-endpoint pacing and the per-session cluster check.
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadTypeScript } from "./support/typescript.mjs";

const t = loadTypeScript(new URL("../lib/rpc-transport.ts", import.meta.url));
const ORIGIN = "https://app.example";
const PROXY = `${ORIGIN}/api/solana`;
const PUBLIC = "https://rpc.public.invalid";
const DEVNET = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";

/** A fake endpoint that records when each method started, per URL. */
function endpoint({ genesis = DEVNET, failUrls = [] } = {}) {
  const starts = [];
  const fetcher = async (url, init) => {
    const request = JSON.parse(init.body);
    starts.push({ url, method: request.method, at: Date.now() });
    if (failUrls.includes(url) && request.method !== "getGenesisHash")
      return new Response("busy", { status: 503 });
    return new Response(
      JSON.stringify({
        jsonrpc: "2.0",
        id: request.id,
        result: request.method === "getGenesisHash" ? genesis : { ok: true },
      }),
      { headers: { "content-type": "application/json" } },
    );
  };
  return { starts, fetcher };
}
/** A Storage-like map; `broken` makes every access throw. */
function storage({ broken = false } = {}) {
  const map = new Map();
  return {
    map,
    getItem: (k) => {
      if (broken) throw new Error("blocked");
      return map.has(k) ? map.get(k) : null;
    },
    setItem: (k, v) => {
      if (broken) throw new Error("blocked");
      map.set(k, String(v));
    },
  };
}
const read = (transport, url, method = "getAccountInfo", id = Math.random()) =>
  transport(url, {
    method: "POST",
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params: [String(id)] }),
  });
const gaps = (starts, method = "getAccountInfo") => {
  const times = starts.filter((s) => s.method === method).map((s) => s.at);
  return times.slice(1).map((at, i) => at - times[i]);
};

test("the same-origin proxy has no spacing and six in flight; public RPCs keep 300ms and three", () => {
  assert.deepEqual({ ...t.pacingFor(PROXY, ORIGIN) }, { spacingMs: 0, maxInFlight: 6 });
  assert.deepEqual({ ...t.pacingFor(PUBLIC, ORIGIN) }, { spacingMs: 300, maxInFlight: 3 });
  // Another site's /api/solana is not our proxy.
  assert.deepEqual(
    { ...t.pacingFor("https://evil.example/api/solana", ORIGIN) },
    { spacingMs: 300, maxInFlight: 3 },
  );
  // Without a known origin nothing is treated as the proxy.
  assert.equal(t.pacingFor(PROXY, undefined).spacingMs, 300);
  assert.equal(t.pacingFor("not a url", ORIGIN).spacingMs, 300);
});

test("reads through the proxy start together instead of 300ms apart", async () => {
  const { starts, fetcher } = endpoint();
  const transport = t.createRpcFetch([PROXY], fetcher, { origin: ORIGIN, storage: null });
  await Promise.all(Array.from({ length: 5 }, () => read(transport, PROXY)));
  assert.ok(gaps(starts).every((gap) => gap < 100), `gaps ${gaps(starts)}`);
});

test("reads on a public RPC stay at least 300ms apart", async () => {
  const { starts, fetcher } = endpoint();
  const transport = t.createRpcFetch([PUBLIC], fetcher, { origin: ORIGIN, storage: null });
  await Promise.all(Array.from({ length: 3 }, () => read(transport, PUBLIC)));
  assert.ok(gaps(starts).every((gap) => gap >= 290), `gaps ${gaps(starts)}`);
});

test("a read that fails over from the proxy is paced by the public RPC", async () => {
  const { starts, fetcher } = endpoint({ failUrls: [PROXY] });
  const transport = t.createRpcFetch([PROXY, PUBLIC], fetcher, { origin: ORIGIN, storage: null });
  await Promise.all(Array.from({ length: 2 }, () => read(transport, PROXY)));
  const publicStarts = starts.filter((s) => s.url === PUBLIC && s.method === "getAccountInfo");
  assert.equal(publicStarts.length, 2);
  assert.ok(publicStarts[1].at - publicStarts[0].at >= 290);
});

test("the cluster check runs once per tab session per endpoint", async () => {
  const store = storage();
  const first = endpoint();
  await read(t.createRpcFetch([PROXY], first.fetcher, { origin: ORIGIN, storage: store }), PROXY);
  assert.equal(first.starts.filter((s) => s.method === "getGenesisHash").length, 1);
  assert.equal(store.map.get(`outcomia:rpc-genesis:${PROXY}`), DEVNET);
  // A new page load in the same session: no probe.
  const second = endpoint();
  await read(t.createRpcFetch([PROXY], second.fetcher, { origin: ORIGIN, storage: store }), PROXY);
  assert.equal(second.starts.filter((s) => s.method === "getGenesisHash").length, 0);
});

test("a stored hash for another cluster is ignored and the endpoint is probed", async () => {
  const store = storage();
  store.map.set(`outcomia:rpc-genesis:${PROXY}`, "SomeOtherClusterHash");
  const { starts, fetcher } = endpoint();
  await read(t.createRpcFetch([PROXY], fetcher, { origin: ORIGIN, storage: store }), PROXY);
  assert.equal(starts.filter((s) => s.method === "getGenesisHash").length, 1);
});

test("blocked storage falls back to probing without breaking reads", async () => {
  const { starts, fetcher } = endpoint();
  const reply = await read(
    t.createRpcFetch([PROXY], fetcher, { origin: ORIGIN, storage: storage({ broken: true }) }),
    PROXY,
  );
  assert.equal(reply.status, 200);
  assert.equal(starts.filter((s) => s.method === "getGenesisHash").length, 1);
});

test("a wrong cluster is never remembered as verified", async () => {
  const store = storage();
  const { fetcher } = endpoint({ genesis: "MainnetGenesisHash" });
  const transport = t.createRpcFetch([PROXY], fetcher, { origin: ORIGIN, storage: store });
  await assert.rejects(read(transport, PROXY), /not Solana devnet/);
  assert.equal(store.map.size, 0);
});
