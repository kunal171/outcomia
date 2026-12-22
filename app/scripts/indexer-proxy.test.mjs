// The same-origin indexer proxy forwards the browser IP only with the shared secret.
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadTypeScript } from "./support/typescript.mjs";

const loaded = loadTypeScript(
  new URL("../lib/graphql/proxy.ts", import.meta.url),
);
// The loader runs in a separate VM realm; copy results into this realm.
const clientIdentityHeaders = (...args) => ({
  ...loaded.clientIdentityHeaders(...args),
});
const SECRET = "0123456789abcdef0123456789abcdef";
const request = (headers) =>
  new Request("https://outcomia.example/api/indexer/auth/challenge", {
    method: "POST",
    headers,
  });

test("forwards the client IP with the secret", () => {
  assert.deepEqual(
    clientIdentityHeaders(request({ "x-real-ip": "203.0.113.7" }), SECRET),
    {
      "x-outcomia-client-ip": "203.0.113.7",
      "x-outcomia-proxy-token": SECRET,
    },
  );
  // Falls back to the first x-forwarded-for entry.
  assert.equal(
    clientIdentityHeaders(
      request({ "x-forwarded-for": "198.51.100.4, 10.0.0.1" }),
      SECRET,
    )["x-outcomia-client-ip"],
    "198.51.100.4",
  );
});

test("sends nothing without a secret or a client IP", () => {
  assert.deepEqual(
    clientIdentityHeaders(request({ "x-real-ip": "203.0.113.7" }), undefined),
    {},
  );
  assert.deepEqual(clientIdentityHeaders(request({}), SECRET), {});
});


const { publicRequestOrigin } = loadTypeScript(new URL("../lib/request-origin.ts", import.meta.url));
const { usesLiveIndexer } = loadTypeScript(new URL("../lib/routes.ts", import.meta.url));
const { indexerStreamRewrites } = loadTypeScript(
  new URL("../lib/graphql/stream-rewrite.ts", import.meta.url),
);

test("trading views use the live stream and passive routes do not", () => {
  for (const path of ["/predictions", "/predictions/multi/market", "/markets/address", "/wallet", "/orders", "/c/market/order"])
    assert.equal(usesLiveIndexer(path), true, path);
  for (const path of ["/", "/about", "/terms", "/guide/wallet", "/wallet/access", "/sign-in/passkey", "/canton/markets"])
    assert.equal(usesLiveIndexer(path), false, path);
});

test("only the canonical production stream is rewritten to an HTTPS indexer", () => {
  const settings = {
    VERCEL_ENV: "production",
    NEXT_PUBLIC_INDEXER_ENABLED: "true",
    INDEXER_API_URL: "https://indexer.example/api/",
  };
  const [rewrite] = indexerStreamRewrites(settings);
  assert.equal(rewrite.source, "/api/indexer/graphql/stream");
  assert.equal(rewrite.destination, "https://indexer.example/api/graphql/live");
  assert.equal(rewrite.has[0].type, "host");
  const host = new RegExp(`^${rewrite.has[0].value}$`);
  assert.ok(host.test("outcomia.xyz"));
  assert.ok(!host.test("outcomia-xyz"));
  for (const override of [
    { VERCEL_ENV: "preview" },
    { NEXT_PUBLIC_INDEXER_ENABLED: "false" },
    { INDEXER_STREAM_REWRITE_DISABLED: "true" },
    { INDEXER_API_URL: "http://indexer.example" },
    { INDEXER_API_URL: "https://user:secret@indexer.example" },
    { INDEXER_API_URL: "https://indexer.example?token=secret" },
  ])
    assert.equal(indexerStreamRewrites({ ...settings, ...override }).length, 0);
});

test("uses the public HTTPS origin for smart-wallet GETs behind a reverse proxy", () => {
  const url = "http://localhost:3195/api/indexer/auth/smart-wallet";
  assert.equal(
    publicRequestOrigin(new Request(url, {
      headers: { Host: "outcomia.example", "X-Forwarded-Proto": "https" },
    })),
    "https://outcomia.example",
  );
  assert.equal(publicRequestOrigin(new Request(url)), "http://localhost:3195");
});


test("rejects mismatched or absent browser origins on indexer POSTs", async () => {
  const url = "http://localhost:3195/api/indexer/auth/challenge";
  const params = Promise.resolve({ path: ["auth", "challenge"] });
  for (const origin of ["https://unrelated.example", "http://outcomia.example", ""]) {
    const request = new Request(url, {
      method: "POST",
      headers: { Host: "outcomia.example", Origin: origin, "X-Forwarded-Proto": "https" },
    });
    assert.equal((await loaded.proxyIndexerRequest(request, { params })).status, 403);
  }
  const matching = new Request(url, {
    method: "POST",
    headers: { Host: "outcomia.example", Origin: "https://outcomia.example", "X-Forwarded-Proto": "https" },
  });
  // The test environment has no indexer URL. A matching origin reaches that check.
  assert.equal((await loaded.proxyIndexerRequest(matching, { params })).status, 503);
});
