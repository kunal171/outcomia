/** Storage boundaries use a fake Turbo service and fetch; no external uploads. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { loadTypeScript } from "./support/typescript.mjs";
const require = createRequire(import.meta.url);
const { PublicKey } = require("@solana/web3.js");
const draft = loadTypeScript(
  new URL("../lib/prediction-rules-draft.ts", import.meta.url),
);
const code = ts.transpileModule(
  readFileSync(new URL("../lib/arweave-rules.ts", import.meta.url), "utf8"),
  {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  },
).outputText;
function fixture({
  response = "{}\n",
  responses = null,
  bytesRemaining = 100000,
  signalCheck = false,
} = {}) {
  const calls = {
    uploads: 0,
    signatures: 0,
    adapter: null,
    content: null,
    type: null,
    tags: null,
    reads: 0,
  };
  const mod = { exports: {} };
  runInNewContext(code, {
    module: mod,
    exports: mod.exports,
    File,
    Buffer,
    TextEncoder,
    AbortSignal,
    setTimeout,
    crypto: globalThis.crypto,
    fetch: async (_url, options) => {
      if (signalCheck) options.signal.throwIfAborted();
      const next = responses ? responses[calls.reads] : null;
      calls.reads++;
      if (next === 404) return new Response("", { status: 404 });
      return new Response(next ?? response);
    },
    require: (name) => {
      if (name === "./prediction-rules-draft") return draft;
      if (name === "@ardrive/turbo-sdk/web")
        return {
          TurboFactory: {
            authenticated: (options) => {
              calls.adapter = options.walletAdapter;
              return {
                getFreeStatus: async () => ({ bytesRemaining }),
                uploadFile: async ({ file, signal, dataItemOpts }) => {
                  signal.throwIfAborted();
                  calls.uploads++;
                  calls.content = await file.text();
                  calls.type = file.type;
                  calls.tags = dataItemOpts.tags;
                  await options.walletAdapter.signMessage(
                    new Uint8Array([1, 2, 3]),
                  );
                  return { id: "a".repeat(43) };
                },
              };
            },
          },
        };
      return require(name);
    },
  });
  return {
    ...mod.exports,
    calls,
    wallet: {
      publicKey: new PublicKey(Buffer.alloc(32, 2)),
      signMessage: async () => {
        calls.signatures++;
        return new Uint8Array(64);
      },
    },
  };
}

test("rules upload preserves reviewed bytes and receipt and cannot authorize SOL payments", async () => {
  const f = fixture();
  const receipt = await f.uploadArweaveRules("{}\n", f.wallet);
  assert.equal(f.calls.content, "{}\n");
  assert.equal(f.calls.signatures, 1);
  assert.equal(receipt.content, "{}\n");
  assert.equal(receipt.owner, f.wallet.publicKey.toBase58());
  assert.equal(receipt.uri, `ar://${"a".repeat(43)}`);
  await assert.rejects(
    f.calls.adapter.signTransaction(),
    /cannot authorize Solana payments/,
  );
  await f.verifyArweaveRules(receipt);
});

test("insufficient free allowance stops before upload or signing", async () => {
  const f = fixture({ bytesRemaining: 0 });
  await assert.rejects(
    f.uploadArweaveRules("{}\n", f.wallet),
    /free upload allowance/,
  );
  assert.equal(f.calls.uploads, 0);
  assert.equal(f.calls.signatures, 0);
});

test("gateway verification rejects changed bytes and honors navigation cancellation", async () => {
  const f = fixture({ response: "{}" });
  await assert.rejects(
    f.verifyArweaveRules({ id: "a".repeat(43), content: "{}\n" }),
    /incomplete/,
  );
  const mismatch = fixture({ response: "[]\n" });
  await assert.rejects(
    mismatch.verifyArweaveRules({ id: "a".repeat(43), content: "{}\n" }),
    /do not match/,
  );
  const canceled = fixture({ signalCheck: true }),
    controller = new AbortController();
  controller.abort();
  await assert.rejects(
    canceled.verifyArweaveRules(
      { id: "a".repeat(43), content: "{}\n" },
      controller.signal,
    ),
    { name: "AbortError" },
  );
});

const evidence = new TextEncoder().encode('{"source":"x"}\n');
const sha = (bytes) => [
  ...require("node:crypto").createHash("sha256").update(bytes).digest(),
];

test("evidence upload keeps the exact bytes, type and hash", async () => {
  const f = fixture({ response: '{"source":"x"}\n' });
  const receipt = await f.uploadArweaveEvidence(
    evidence,
    "application/json",
    f.wallet,
  );
  assert.equal(f.calls.content, '{"source":"x"}\n');
  assert.equal(f.calls.type, "application/json");
  assert.ok(
    f.calls.tags.some(
      (t) =>
        t.name === "Document-Type" && t.value === "Prediction-Market-Evidence",
    ),
  );
  assert.deepEqual([...receipt.sha256], sha(evidence));
  assert.equal(receipt.uri, `ar://${"a".repeat(43)}`);
  assert.equal(receipt.size, evidence.byteLength);
  await f.verifyArweaveEvidence(receipt, evidence);
});

test("evidence verification rejects changed bytes and waits for a delayed gateway", async () => {
  const changed = fixture({ response: '{"source":"y"}\n' });
  await assert.rejects(
    changed.verifyArweaveEvidence({ id: "a".repeat(43) }, evidence),
    /does not match/,
  );
  const delayed = fixture({ responses: [404, '{"source":"x"}\n'] });
  await delayed.verifyArweaveEvidence({ id: "a".repeat(43) }, evidence);
  assert.equal(delayed.calls.reads, 2);
});

test("a cancelled evidence upload signs and uploads nothing", async () => {
  const f = fixture(),
    controller = new AbortController();
  controller.abort();
  await assert.rejects(
    f.uploadArweaveEvidence(
      evidence,
      "application/json",
      f.wallet,
      controller.signal,
    ),
    { name: "AbortError" },
  );
  assert.equal(f.calls.uploads, 0);
  assert.equal(f.calls.signatures, 0);
});

test("evidence files are limited by type and size before upload", async () => {
  const f = fixture();
  assert.match(f.evidenceIssue(0, "application/json"), /empty/);
  assert.match(f.evidenceIssue(96 * 1024 + 1, "application/json"), /96 KB/);
  assert.match(f.evidenceIssue(10, "text/html"), /JSON, text, PDF/);
  assert.equal(f.evidenceIssue(10, "image/png"), null);
  await assert.rejects(
    f.uploadArweaveEvidence(evidence, "text/html", f.wallet),
    /JSON, text, PDF/,
  );
  assert.equal(f.calls.uploads, 0);
});

test("saved evidence receipts are reused only for the same wallet and file", async () => {
  const f = fixture();
  const receipt = await f.uploadArweaveEvidence(
    evidence,
    "application/json",
    f.wallet,
  );
  const store = new Map();
  const storage = {
    setItem: (k, v) => store.set(k, v),
    getItem: (k) => store.get(k) ?? null,
  };
  f.saveEvidenceUpload(receipt, storage);
  const owner = f.wallet.publicKey.toBase58();
  assert.equal(
    f.savedEvidenceUpload(owner, sha(evidence), storage).id,
    receipt.id,
  );
  assert.equal(
    f.savedEvidenceUpload(
      new PublicKey(Buffer.alloc(32, 3)).toBase58(),
      sha(evidence),
      storage,
    ),
    null,
  );
  assert.equal(
    f.savedEvidenceUpload(owner, sha(new Uint8Array([1])), storage),
    null,
  );
  // A tampered receipt is ignored.
  const [key] = store.keys();
  store.set(
    key,
    JSON.stringify({ ...JSON.parse(store.get(key)), uri: "https://x" }),
  );
  assert.equal(f.savedEvidenceUpload(owner, sha(evidence), storage), null);
});
