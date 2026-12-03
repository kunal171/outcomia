// Canton registry context (issue #127): only a session linked to the party,
// and a per-party limit.
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadTypeScript } from "./support/typescript.mjs";
const a = loadTypeScript(new URL("../lib/canton/context-auth.ts", import.meta.url));

const ENV = { INDEXER_API_URL: "https://indexer.example/", INDEXER_PROXY_SECRET: "s" };
const req = (cookie) =>
  new Request("https://outcomia.xyz/api/canton/context", {
    method: "POST",
    headers: { ...(cookie ? { cookie } : {}), "x-real-ip": "198.51.100.7" },
  });

test("parties come from the caller's indexer session", async () => {
  const seen = [];
  const indexer = async (url, init) => {
    seen.push({ url: String(url), init });
    return Response.json({ id: "u", wallet: null, parties: ["alice::1220ab"], signedInWith: "canton" });
  };
  assert.deepEqual([...(await a.sessionParties(req("outcomia_session=abc"), ENV, indexer))], ["alice::1220ab"]);
  assert.equal(seen[0].url, "https://indexer.example/auth/me");
  assert.equal(seen[0].init.headers.cookie, "outcomia_session=abc");
  assert.equal(seen[0].init.headers.origin, "https://outcomia.xyz");
});

test("no session, a signed-out reply or a broken indexer gives no parties", async () => {
  let called = false;
  const never = async () => { called = true; return Response.json({}); };
  assert.equal(await a.sessionParties(req(null), ENV, never), null);
  assert.equal(called, false); // nothing to ask without a cookie
  assert.equal(await a.sessionParties(req("c=1"), ENV, async () => Response.json(null)), null);
  assert.equal(await a.sessionParties(req("c=1"), ENV, async () => new Response("x", { status: 500 })), null);
  assert.equal(await a.sessionParties(req("c=1"), ENV, async () => { throw new Error("down"); }), null);
  assert.equal(await a.sessionParties(req("c=1"), { INDEXER_API_URL: "https://u:p@indexer.example" }, never), null);
  // Non-string entries are dropped, so they can't match.
  const odd = await a.sessionParties(req("c=1"), ENV, async () => Response.json({ parties: [7, "bob::12"] }));
  assert.deepEqual([...odd], ["bob::12"]);
});

test("each party gets CONTEXT_LIMIT requests a minute", async () => {
  const env = {};
  let t = 0;
  const now = () => t;
  for (let i = 0; i < a.CONTEXT_LIMIT; i++)
    assert.equal(await a.allowContextRequest("p1", env, fetch, now), true);
  assert.equal(await a.allowContextRequest("p1", env, fetch, now), false);
  // Another party has its own count; a new minute starts over.
  assert.equal(await a.allowContextRequest("p2", env, fetch, now), true);
  t = 60_000;
  assert.equal(await a.allowContextRequest("p1", env, fetch, now), true);
});

test("the limit is shared in Upstash, and falls back if Upstash fails", async () => {
  const env = { UPSTASH_REDIS_REST_URL: "https://redis.example/", UPSTASH_REDIS_REST_TOKEN: "t" };
  let n = a.CONTEXT_LIMIT;
  const redis = async (url, init) => {
    assert.equal(url, "https://redis.example");
    assert.match(JSON.parse(init.body)[3], /^outcomia:canton-context:\d+:p3$/);
    return Response.json({ result: ++n });
  };
  assert.equal(await a.allowContextRequest("p3", env, redis), false);
  assert.equal(await a.allowContextRequest("p4", env, async () => { throw new Error("down"); }), true);
});
