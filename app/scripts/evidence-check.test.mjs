/** Evidence checks use a fake transport; nothing is fetched. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { loadTypeScript } from "./support/typescript.mjs";

const { checkEvidence, MAX_EVIDENCE_CHECK_BYTES } = loadTypeScript(
  new URL("../lib/evidence-check.ts", import.meta.url),
);
// Results come from the vm context; compare them as plain data.
const check = async (...args) =>
  JSON.parse(JSON.stringify(await checkEvidence(...args)));
const sha = (bytes) => [...createHash("sha256").update(bytes).digest()];
let next = 0;
// A fresh Arweave ID per test, so the module cache never carries over.
const arId = () => `ar://${String(next++).padStart(42, "a")}A`;
function transport(...responses) {
  const calls = [];
  const fetch = async (url) => {
    calls.push(url);
    // Once the scripted responses run out, every other gateway is offline.
    const r = responses.shift() ?? new TypeError("offline");
    if (r instanceof Error) throw r;
    return r;
  };
  return { fetch, calls };
}

test("verified JSON is shown as text; the ar:// reference resolves to HTTPS", async () => {
  const bytes = Buffer.from('{"source":"https://example.com","value":3}\n');
  const uri = arId();
  const t = transport(new Response(bytes));
  const result = await check(uri, sha(bytes), t.fetch);
  assert.equal(result.state, "verified");
  assert.equal(
    result.json,
    JSON.stringify({ source: "https://example.com", value: 3 }, null, 2),
  );
  assert.deepEqual(t.calls, [`https://arweave.net/raw/${uri.slice(5)}`]);
  // Cached per reference and hash.
  await check(uri, sha(bytes), t.fetch);
  assert.equal(t.calls.length, 1);
});

test("other bytes are a mismatch", async () => {
  const t = transport(new Response("tampered"));
  const result = await check(arId(), sha("original"), t.fetch);
  assert.deepEqual(result, { state: "mismatch" });
});

test("a verified non-JSON file has no text preview", async () => {
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const t = transport(new Response(png));
  const result = await check(arId(), sha(png), t.fetch);
  assert.deepEqual(result, { state: "verified", json: null });
});

test("files over the cap are not downloaded or hashed", async () => {
  const declared = transport(
    new Response("x", {
      headers: { "content-length": String(MAX_EVIDENCE_CHECK_BYTES + 1) },
    }),
  );
  assert.deepEqual(await check(arId(), sha("x"), declared.fetch), {
    state: "unavailable",
    reason: "too-large",
  });
  // No length header: stop once the streamed bytes pass the cap.
  const chunk = new Uint8Array(1024 * 1024);
  let sent = 0;
  const body = new ReadableStream({
    pull(controller) {
      sent++;
      if (sent > 10) controller.close();
      else controller.enqueue(chunk);
    },
  });
  const streamed = transport(new Response(body));
  assert.deepEqual(await check(arId(), sha("x"), streamed.fetch), {
    state: "unavailable",
    reason: "too-large",
  });
  assert.ok(sent <= 7, `read ${sent} chunks`);
});

test("unreachable evidence is retried on the next check", async () => {
  const uri = arId();
  const bytes = Buffer.from("evidence");
  // One failure per gateway, then a working gateway on the next view.
  const t = transport(
    new TypeError("Failed to fetch"),
    new Response("gone", { status: 404 }),
    new Response("down", { status: 502 }),
    new Response(bytes),
  );
  assert.deepEqual(await check(uri, sha(bytes), t.fetch), {
    state: "unavailable",
    reason: "unreachable",
  });
  assert.equal(t.calls.length, 3);
  // The failed result is dropped from the cache once it settles.
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal((await check(uri, sha(bytes), t.fetch)).state, "verified");
  assert.equal(t.calls.length, 4);
});

test("an HTTPS reference is read from its own URL only", async () => {
  const t = transport();
  const uri = "https://example.com/evidence.json";
  assert.deepEqual(await check(uri, sha("x"), t.fetch), {
    state: "unavailable",
    reason: "unreachable",
  });
  assert.deepEqual(t.calls, [uri]);
});

test("only ar:// and HTTPS references are fetched", async () => {
  const t = transport();
  for (const uri of [
    "http://example.com/evidence.json",
    "ipfs://bafy",
    "javascript:alert(1)",
    "ar://short",
    "",
  ])
    assert.deepEqual(await check(uri, sha("x"), t.fetch), {
      state: "unavailable",
      reason: "unsupported",
    });
  assert.equal(t.calls.length, 0);
});
