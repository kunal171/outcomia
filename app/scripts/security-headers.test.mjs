// Security headers (issue #124): what is enforced, and the report-only policy.
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadTypeScript } from "./support/typescript.mjs";
const h = loadTypeScript(new URL("../lib/security-headers.ts", import.meta.url));

const byKey = (env = {}) =>
  Object.fromEntries(Array.from(h.securityHeaders(env), (x) => [x.key, x.value]));

test("framing, sniffing and referrers are locked down and enforced", () => {
  const headers = byKey();
  assert.match(headers["Content-Security-Policy"], /frame-ancestors 'none'/);
  assert.match(headers["Content-Security-Policy"], /object-src 'none'/);
  // The enforced policy must not limit scripts or connections yet.
  assert.doesNotMatch(headers["Content-Security-Policy"], /script-src|connect-src|default-src/);
  assert.equal(headers["X-Frame-Options"], "DENY");
  assert.equal(headers["X-Content-Type-Options"], "nosniff");
  assert.equal(headers["Referrer-Policy"], "strict-origin-when-cross-origin");
  assert.match(headers["Permissions-Policy"], /camera=\(\)/);
});

test("production keeps previous page paths out of Vercel Analytics", () => {
  assert.equal(byKey({ VERCEL_ENV: "production" })["Referrer-Policy"], "strict-origin");
});

test("the report-only policy lists the build's RPC endpoints", () => {
  const policy = byKey({
    NEXT_PUBLIC_SOLANA_RPC_URL: "https://rpc.example.com/?api-key=secret",
    NEXT_PUBLIC_SOLANA_RPC_FALLBACK_URLS: " https://b.example.org , javascript:alert(1), not a url",
    NEXT_PUBLIC_SOLANA_WS_URL: "wss://ws.example.net",
  })["Content-Security-Policy-Report-Only"];
  const connect = policy.split("; ").find((d) => d.startsWith("connect-src")).split(" ");
  for (const origin of [
    "'self'",
    "https://rpc.example.com",
    "wss://rpc.example.com",
    "https://b.example.org",
    "wss://b.example.org",
    "wss://ws.example.net",
    "https://www.googletagmanager.com",
  ])
    assert.ok(connect.includes(origin), origin);
  // Origins only: keys in a query string never reach a header.
  assert.doesNotMatch(policy, /secret|javascript|not a url/);
  assert.match(policy, /frame-ancestors 'none'/);
  assert.match(policy, /script-src 'self'/);
});

test("rpcOrigins dedupes and ignores blanks", () => {
  assert.deepEqual(
    [...h.rpcOrigins({ NEXT_PUBLIC_SOLANA_RPC_URL: "https://a.io/x", NEXT_PUBLIC_SOLANA_RPC_FALLBACK_URLS: "https://a.io/y,," })],
    ["https://a.io", "wss://a.io"],
  );
});

test("the mainnet RPC is allowed only when storage top-ups are on", () => {
  const connect = (env) =>
    byKey(env)["Content-Security-Policy-Report-Only"]
      .split("; ")
      .find((d) => d.startsWith("connect-src"))
      .split(" ");
  assert.ok(!connect({}).includes("https://api.mainnet-beta.solana.com"));
  assert.ok(
    connect({ NEXT_PUBLIC_STORAGE_TOP_UP_ENABLED: "true" }).includes(
      "https://api.mainnet-beta.solana.com",
    ),
  );
  for (const gateway of ["https://arweave.net", "https://ar-io.dev"])
    assert.ok(connect({}).includes(gateway), gateway);
});
