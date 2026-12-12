import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { loadTypeScript } from "./support/typescript.mjs";
const module = { exports: {} };
runInNewContext(
  ts.transpileModule(
    readFileSync(new URL("../lib/rpc-proxy.ts", import.meta.url), "utf8"),
    {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
      },
    },
  ).outputText,
  {
    module,
    exports: module.exports,
    require(name) {
      assert.equal(name, "./request-origin");
      return loadTypeScript(new URL("../lib/request-origin.ts", import.meta.url));
    },
    Response,
    Request,
    TextDecoder,
    Uint8Array,
    AbortSignal,
    URL,
    TextEncoder,
    crypto: globalThis.crypto,
    Number,
    JSON,
    Math,
    Array,
    String,
    Date: { now: () => 1000000 },
  },
);
const { handleRpcProxy, upstashRpcLimit } = module.exports,
  secret = "test-key-never-public",
  endpoint = "https://devnet.helius-rpc.com/?api-key=" + secret,
  programId = "AG4ztZvcZjzFKjoXLzH8M6U3if9CwVFTXH2FHjqg7SdL";
let peer = 0;
const request = (method, params = [], headers = {}) =>
  new Request("https://outcomia.example/api/solana", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-real-ip": String(++peer),
      ...headers,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
test("forwards the RPC body once while keeping the private endpoint out of the response", async () => {
  let count = 0;
  const r = await handleRpcProxy(request("getBalance", [programId]), {
    endpoint,
    programId,
    fetcher: async (url, init) => {
      count++;
      assert.equal(new URL(url).searchParams.get("api-key"), secret);
      assert.equal(init.cache, "no-store");
      assert.equal(JSON.parse(init.body).method, "getBalance");
      return Response.json({ jsonrpc: "2.0", id: 1, result: 123 });
    },
  });
  assert.equal(r.status, 200);
  assert.equal((await r.json()).result, 123);
  assert.equal(count, 1);
});
test("accepts the public browser origin when Next sits behind a TLS proxy", async () => {
  const r = await handleRpcProxy(new Request("http://127.0.0.1:3195/api/solana", {
    method: "POST",
    headers: {
      Host: "outcomia.example",
      Origin: "https://outcomia.example",
      "X-Forwarded-Proto": "https",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getBalance", params: [programId] }),
  }), {
    endpoint,
    programId,
    fetcher: async () => Response.json({ jsonrpc: "2.0", id: 1, result: 123 }),
  });
  assert.equal(r.status, 200);
});

test("signed broadcasts are forwarded once, with no server retry", async () => {
  let count = 0;
  const r = await handleRpcProxy(
    request("sendTransaction", ["signed-bytes", { encoding: "base64" }]),
    {
      endpoint,
      programId,
      fetcher: async () => {
        count++;
        throw Error(endpoint);
      },
    },
  );
  assert.equal(r.status, 503);
  assert.equal(count, 1);
  assert(!(await r.text()).includes(secret));
});
test("redacts an upstream error containing its URL and key", async () => {
  const r = await handleRpcProxy(request("getGenesisHash"), {
    endpoint,
    programId,
    fetcher: async () =>
      Response.json({
        jsonrpc: "2.0",
        id: 1,
        error: { code: -1, message: endpoint + " " + secret },
      }),
  });
  const text = await r.text();
  assert(!text.includes(secret));
  assert(text.includes("<redacted>"));
});
test("preserves rate limiting without forwarding a provider error body", async () => {
  const r = await handleRpcProxy(request("getGenesisHash"), {
    endpoint,
    programId,
    fetcher: async () => new Response(secret, { status: 429 }),
  });
  assert.equal(r.status, 429);
  assert.equal(r.headers.get("retry-after"), "10");
  assert(!(await r.text()).includes(secret));
});
test("rejects other origins, arbitrary methods and global account scans before contacting upstream", async () => {
  let calls = 0;
  const config = {
    endpoint,
    programId,
    fetcher: async () => {
      calls++;
      return Response.json({});
    },
  };
  assert.equal(
    (
      await handleRpcProxy(
        request("getGenesisHash", [], { origin: "https://evil.example" }),
        config,
      )
    ).status,
    403,
  );
  assert.equal(
    (await handleRpcProxy(request("getBlock", [1]), config)).status,
    400,
  );
  assert.equal(
    (
      await handleRpcProxy(
        request("getProgramAccounts", ["other-program"]),
        config,
      )
    ).status,
    400,
  );
  assert.equal(
    (
      await handleRpcProxy(
        request("getMultipleAccounts", [Array(101).fill(programId)]),
        config,
      )
    ).status,
    400,
  );
  assert.equal(calls, 0);
});
test("the upstream URL is fixed server configuration, not a caller-selected proxy target", async () => {
  let calls = 0;
  const r = await handleRpcProxy(request("getBalance", [programId]), {
    endpoint: "https://attacker.example",
    programId,
    fetcher: async () => {
      calls++;
      return Response.json({});
    },
  });
  assert.equal(r.status, 503);
  assert.equal(calls, 0);
});
test("caps request and response sizes", async () => {
  const r = await handleRpcProxy(
    request("sendTransaction", ["x".repeat(65537)]),
    {
      endpoint,
      programId,
      fetcher: async () => {
        throw Error("must not fetch");
      },
    },
  );
  assert.equal(r.status, 400);
  const large = await handleRpcProxy(request("getBalance", [programId]), {
    endpoint,
    programId,
    fetcher: async () => new Response("x".repeat(4 * 1024 * 1024 + 1)),
  });
  assert.equal(large.status, 503);
});
test("bounds batches and charges each RPC call to the per-instance peer allowance", async () => {
  let calls = 0;
  const config = {
    endpoint,
    programId,
    fetcher: async () => {
      calls++;
      return Response.json([]);
    },
  };
  const message = {
    jsonrpc: "2.0",
    id: 1,
    method: "getGenesisHash",
    params: [],
  };
  const make = () =>
    new Request("https://outcomia.example/api/solana", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-real-ip": "batch-peer",
      },
      body: JSON.stringify(Array(25).fill(message)),
    });
  assert.equal((await handleRpcProxy(make(), config)).status, 200);
  assert.equal((await handleRpcProxy(make(), config)).status, 200);
  assert.equal((await handleRpcProxy(make(), config)).status, 429);
  assert.equal(calls, 2);
});

test("a shared limit across instances refuses, and its outage does not", async () => {
  const upstream = async () =>
    Response.json({ jsonrpc: "2.0", id: 1, result: 5 });
  const seen = [];
  const run = (answer) =>
    handleRpcProxy(request("getSlot"), {
      endpoint,
      programId,
      fetcher: upstream,
      sharedLimit: async (peer, cost) => {
        seen.push(cost);
        return answer;
      },
    });
  assert.equal((await run(false)).status, 429);
  assert.equal((await run(true)).status, 200);
  // Store unreachable: the local limit alone decides.
  assert.equal((await run(null)).status, 200);
  assert.deepEqual(seen, [1, 1, 1]);
});

test("the Upstash limiter counts per client and window, and fails open", async () => {
  const calls = [];
  let count = 0;
  const redis = async (url, init) => {
    calls.push({ url, init });
    const [, , , key, cost] = JSON.parse(init.body);
    count += Number(cost);
    return Response.json({ result: count, key });
  };
  const limit = upstashRpcLimit("https://redis.example", "tok", redis, () => 1_000_000);
  assert.equal(await limit("203.0.113.9", 59), true);
  assert.equal(await limit("203.0.113.9", 1), true); // 60: at the limit
  assert.equal(await limit("203.0.113.9", 1), false); // 61: over
  const body = JSON.parse(calls[0].init.body);
  assert.equal(body[0], "EVAL");
  assert.match(body[3], /^outcomia:rpc:100:[0-9a-f]{24}$/);
  assert.doesNotMatch(calls[0].init.body, /203\.0\.113\.9/); // no raw IP stored
  assert.equal(calls[0].init.headers.authorization, "Bearer tok");
  // Errors and bad replies leave the decision to the local limit.
  const failing = upstashRpcLimit("https://redis.example", "tok", async () => {
    throw new Error("down");
  });
  assert.equal(await failing("x", 1), null);
  const bad = upstashRpcLimit("https://redis.example", "tok", async () => new Response("nope", { status: 500 }));
  assert.equal(await bad("x", 1), null);
});

const backupSecret = "backup-key-never-public",
  backup = "https://devnet.helius-rpc.com/?api-key=" + backupSecret;
/** A fetcher that answers per endpoint key: a Response, or a thrown error. */
const upstreams = (answers) => {
  const seen = [];
  return {
    seen,
    fetcher: async (url) => {
      const key = new URL(url).searchParams.get("api-key");
      seen.push(key === secret ? "primary" : "backup");
      const answer = answers[key === secret ? "primary" : "backup"];
      if (answer instanceof Error) throw answer;
      return answer();
    },
  };
};

test("a read the primary refuses or cannot answer goes to the backup, and neither key leaks", async () => {
  for (const primary of [
    () => new Response(secret, { status: 429 }),
    () => new Response(secret, { status: 401 }),
    () => new Response(secret, { status: 502 }),
    new Error(endpoint),
  ]) {
    const u = upstreams({
      primary,
      backup: () =>
        Response.json({
          jsonrpc: "2.0",
          id: 1,
          result: `from backup ${backup} ${endpoint}`,
        }),
    });
    const r = await handleRpcProxy(request("getGenesisHash"), {
      endpoint,
      backup,
      programId,
      fetcher: u.fetcher,
    });
    assert.equal(r.status, 200);
    assert.deepEqual(u.seen, ["primary", "backup"]);
    const text = await r.text();
    assert(!text.includes(secret) && !text.includes(backupSecret));
    assert(text.includes("from backup <redacted>"));
  }
});

test("a signed transaction goes to the backup only when the primary refused it", async () => {
  const send = () =>
    request("sendTransaction", ["signed-bytes", { encoding: "base64" }]);
  const ok = () => Response.json({ jsonrpc: "2.0", id: 1, result: "sig" });
  // A server error or no answer: it may already be on its way. No replay.
  for (const primary of [
    () => new Response("", { status: 503 }),
    new Error("timeout"),
  ]) {
    const u = upstreams({ primary, backup: ok });
    const r = await handleRpcProxy(send(), {
      endpoint,
      backup,
      programId,
      fetcher: u.fetcher,
    });
    assert.equal(r.status, 503);
    assert.deepEqual(u.seen, ["primary"]);
  }
  // Refused outright (rate limit): never processed, so the backup sends it.
  const u = upstreams({
    primary: () => new Response("", { status: 429 }),
    backup: ok,
  });
  const r = await handleRpcProxy(send(), {
    endpoint,
    backup,
    programId,
    fetcher: u.fetcher,
  });
  assert.equal(r.status, 200);
  assert.deepEqual(u.seen, ["primary", "backup"]);
});

test("the backup's own failure is reported like the primary's, and a bad backup URL is ignored", async () => {
  const u = upstreams({
    primary: () => new Response("", { status: 429 }),
    backup: () => new Response("", { status: 429 }),
  });
  const r = await handleRpcProxy(request("getGenesisHash"), {
    endpoint,
    backup,
    programId,
    fetcher: u.fetcher,
  });
  assert.equal(r.status, 429);
  assert.deepEqual(u.seen, ["primary", "backup"]);
  const v = upstreams({ primary: () => new Response("", { status: 429 }) });
  const s = await handleRpcProxy(request("getGenesisHash"), {
    endpoint,
    backup: "https://evil.example/?api-key=x",
    programId,
    fetcher: v.fetcher,
  });
  assert.equal(s.status, 429);
  assert.deepEqual(v.seen, ["primary"]);
});
