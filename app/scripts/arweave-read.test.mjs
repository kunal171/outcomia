/** Gateway reads use a fake transport; nothing is fetched. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { loadTypeScript } from "./support/typescript.mjs";

const { ARWEAVE_GATEWAYS, documentReadUrls, readVerifiedDocument } =
  loadTypeScript(new URL("../lib/arweave-read.ts", import.meta.url));
const { loadRulesDocument, RULES_TOO_LARGE } = loadTypeScript(
  new URL("../lib/rules-document.ts", import.meta.url),
);
const { referenceIssue, ARWEAVE_REQUIRED } = loadTypeScript(
  new URL("../lib/document-reference.ts", import.meta.url),
);
const sha = (bytes) => [...createHash("sha256").update(bytes).digest()];
const id = (c) => `${c.repeat(42)}A`;
// Results come from the vm context; compare them as plain data.
const plain = (value) => JSON.parse(JSON.stringify(value));
const text = (read) => Buffer.from(read.bytes).toString();
function transport(...responses) {
  const calls = [];
  const fetch = async (url) => {
    calls.push(url);
    const r = responses.shift() ?? new TypeError("offline");
    if (r instanceof Error) throw r;
    return r;
  };
  return { fetch, calls };
}

test("ar:// reads every gateway's raw path; HTTPS reads only itself", () => {
  assert.deepEqual(
    plain(documentReadUrls(`ar://${id("a")}`)),
    plain(ARWEAVE_GATEWAYS.map((g) => `${g}/raw/${id("a")}`)),
  );
  assert.ok(ARWEAVE_GATEWAYS.length >= 3);
  assert.deepEqual(plain(documentReadUrls("https://example.com/r.json")), [
    "https://example.com/r.json",
  ]);
  for (const reference of [
    "http://example.com/r.json",
    "ar://short",
    `ar://${id("a")}/path`,
    // 43 characters, but the last one's unused bits are set.
    `ar://${"a".repeat(43)}`,
    "ipfs://bafy",
    "",
  ])
    assert.deepEqual(plain(documentReadUrls(reference)), []);
});

test("a down gateway, a 404 and a wrong copy fall through to a matching copy", async () => {
  const urls = documentReadUrls(`ar://${id("b")}`);
  const t = transport(
    new TypeError("Failed to fetch"),
    new Response("tampered"),
    new Response("rules"),
  );
  const read = await readVerifiedDocument(urls, sha("rules"), 1024, t.fetch);
  assert.equal(read.state, "verified");
  assert.equal(text(read), "rules");
  assert.deepEqual(t.calls, plain(urls));
  // The first matching copy wins; later gateways are not asked.
  const first = transport(new Response("rules"));
  await readVerifiedDocument(urls, sha("rules"), 1024, first.fetch);
  assert.equal(first.calls.length, 1);
  const missing = transport(new Response("gone", { status: 404 }));
  assert.equal(
    (await readVerifiedDocument(urls, sha("rules"), 1024, missing.fetch)).state,
    "unreachable",
  );
});

test("a mismatch needs every reachable copy to differ", async () => {
  const urls = documentReadUrls(`ar://${id("c")}`);
  const t = transport(new Response("first"), new Response("second"));
  const read = await readVerifiedDocument(urls, sha("rules"), 1024, t.fetch);
  assert.equal(read.state, "mismatch");
  assert.equal(text(read), "first");
  assert.equal(t.calls.length, 3);
});

test("an oversized copy is skipped, not hashed", async () => {
  const urls = documentReadUrls(`ar://${id("d")}`);
  const big = () =>
    new Response("x", { headers: { "content-length": "2048" } });
  assert.equal(
    (await readVerifiedDocument(urls, sha("x"), 1024, transport(big()).fetch))
      .state,
    "too-large",
  );
  // A smaller matching copy elsewhere still verifies.
  const t = transport(big(), new Response("x"));
  assert.equal(
    (await readVerifiedDocument(urls, sha("x"), 1024, t.fetch)).state,
    "verified",
  );
});

test("rules load from the first matching gateway; a wrong copy is marked", async () => {
  const rules = '{"title":"Rules"}\n';
  const verified = await loadRulesDocument(
    `ar://${id("e")}`,
    sha(rules),
    transport(new Response("bad gateway", { status: 502 }), new Response(rules))
      .fetch,
  );
  assert.deepEqual(plain(verified), {
    doc: { title: "Rules" },
    verified: true,
  });
  const changed = await loadRulesDocument(
    `ar://${id("f")}`,
    sha(rules),
    transport(new Response('{"title":"Other"}')).fetch,
  );
  assert.deepEqual(plain(changed), {
    doc: { title: "Other" },
    verified: false,
  });
  await assert.rejects(
    loadRulesDocument(`ar://${id("g")}`, sha(rules), transport().fetch),
    /No gateway served the document/,
  );
  await assert.rejects(
    loadRulesDocument(
      `ar://${id("h")}`,
      sha(rules),
      transport(
        new Response("x", { headers: { "content-length": String(1 << 20) } }),
      ).fetch,
    ),
    (error) => error.message === RULES_TOO_LARGE,
  );
  await assert.rejects(
    loadRulesDocument("http://example.com/r.json", sha(rules)),
    /No rules document/,
  );
});

test("a cancelled read stops instead of trying the next gateway", async () => {
  const urls = documentReadUrls(`ar://${id("i")}`);
  const controller = new AbortController();
  const calls = [];
  const fetch = async (url, { signal }) => {
    calls.push(url);
    controller.abort(new Error("cancelled"));
    signal.throwIfAborted();
  };
  await assert.rejects(
    readVerifiedDocument(urls, sha("x"), 1024, fetch, controller.signal),
    /cancelled/,
  );
  assert.equal(calls.length, 1);
});

test("new references: ar:// always; HTTPS only while Arweave is not required", () => {
  const ar = `ar://${id("j")}`;
  assert.equal(ARWEAVE_REQUIRED, false);
  assert.equal(referenceIssue(ar), null);
  assert.equal(referenceIssue(ar, true), null);
  assert.equal(referenceIssue("https://example.com/evidence.json"), null);
  assert.match(
    referenceIssue("https://example.com/evidence.json", true),
    /ar:\/\/ reference/,
  );
  for (const bad of [
    "http://example.com/e.json",
    "ar://short",
    `ar://${"e".repeat(43)}`,
    `https://example.com/${"x".repeat(200)}`,
    "",
  ])
    assert.match(referenceIssue(bad), /ar:\/\/ or HTTPS/);
});
