/** Storage boundaries use a fake Turbo service and fetch; no external uploads. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { loadTypeScript } from "./support/typescript.mjs";
const require = createRequire(import.meta.url);
const { PublicKey, SystemProgram, Transaction } = require("@solana/web3.js");
const TURBO_SOLANA = "HepiT2k93CFQaSB7i3ZNXhybZKn5MeWiv3UkLsaJKk4i";
const UPLOAD_ID = `${"a".repeat(42)}A`;
const draft = loadTypeScript(
  new URL("../lib/prediction-rules-draft.ts", import.meta.url),
);
const arweaveRead = loadTypeScript(
  new URL("../lib/arweave-read.ts", import.meta.url),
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
  cost = "1000",
  balance = "0",
  wincPerProbe = "100000",
  // What the fake SDK puts in its top-up transaction.
  topUpTarget = TURBO_SOLANA,
  topUpExtra = 0,
  // Whether a top-up shows up in the balance right away.
  credited = true,
} = {}) {
  const calls = {
    topUps: [],
    transactions: 0,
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
    process: { env: {} },
    Date,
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
      if (name === "./arweave-read") return arweaveRead;
      if (name === "@ardrive/turbo-sdk/web")
        return {
          TurboFactory: {
            authenticated: (options) => {
              calls.adapter = options.walletAdapter;
              return {
                getFreeStatus: async () => ({ bytesRemaining }),
                getUploadCosts: async ({ bytes }) =>
                  bytes.map(() => ({ winc: cost, adjustments: [] })),
                getBalance: async () => ({ winc: balance }),
                getWincForToken: async ({ tokenAmount }) => {
                  assert.equal(tokenAmount, "1000000");
                  return { winc: wincPerProbe };
                },
                getTurboCryptoWallets: async () => ({ solana: TURBO_SOLANA }),
                topUpWithTokens: async ({ tokenAmount }) => {
                  const from = options.walletAdapter.publicKey;
                  const tx = new Transaction({
                    feePayer: from,
                    blockhash: "11111111111111111111111111111111",
                    lastValidBlockHeight: 1,
                  }).add(
                    SystemProgram.transfer({
                      fromPubkey: from,
                      toPubkey: new PublicKey(topUpTarget),
                      lamports: BigInt(tokenAmount) + BigInt(topUpExtra),
                    }),
                  );
                  await options.walletAdapter.signTransaction(tx);
                  calls.topUps.push(tokenAmount);
                  if (credited) balance = cost;
                  return { id: "fund", target: TURBO_SOLANA };
                },
                uploadFile: async ({ file, signal, dataItemOpts }) => {
                  signal.throwIfAborted();
                  calls.uploads++;
                  calls.content = await file.text();
                  calls.type = file.type;
                  calls.tags = dataItemOpts.tags;
                  await options.walletAdapter.signMessage(
                    new Uint8Array([1, 2, 3]),
                  );
                  return { id: UPLOAD_ID };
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
      signTransaction: async (tx) => {
        calls.transactions++;
        return tx;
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
  assert.equal(receipt.uri, `ar://${UPLOAD_ID}`);
  await assert.rejects(
    f.calls.adapter.signTransaction(),
    /cannot authorize Solana payments/,
  );
  await f.verifyArweaveRules(receipt);
});

test("past the free allowance, the cost is quoted before anything is signed", async () => {
  const f = fixture({ bytesRemaining: 0 });
  const error = await f.uploadArweaveRules("{}\n", f.wallet).catch((e) => e);
  assert.ok(error instanceof f.StoragePaymentRequired);
  // 1000 winc at 100000 winc per 0.001 SOL is 10000 lamports, plus 20%.
  assert.deepEqual(JSON.parse(JSON.stringify(error.quote)), {
    owner: f.wallet.publicKey.toBase58(),
    bytes: 3 + 4096,
    costWinc: "1000",
    balanceWinc: "0",
    topUpLamports: "12000",
  });
  assert.equal(f.calls.uploads, 0);
  assert.equal(f.calls.signatures, 0);
  assert.equal(f.calls.transactions, 0);
});

test("an approved quote uses existing credits without any payment", async () => {
  const f = fixture({ bytesRemaining: 0, balance: "5000" });
  const { quote } = await f
    .uploadArweaveRules("{}\n", f.wallet)
    .catch((e) => e);
  assert.equal(quote.topUpLamports, null);
  await f.uploadArweaveRules("{}\n", f.wallet, { approved: quote });
  assert.equal(f.calls.uploads, 1);
  assert.equal(f.calls.transactions, 0);
  assert.deepEqual(f.calls.topUps, []);
});

test("a higher price needs a new approval", async () => {
  const f = fixture({ bytesRemaining: 0, balance: "5000" });
  const { quote } = await f
    .uploadArweaveRules("{}\n", f.wallet)
    .catch((e) => e);
  const cheaper = { ...quote, costWinc: "999" };
  await assert.rejects(
    f.uploadArweaveRules("{}\n", f.wallet, { approved: cheaper }),
    (e) => e instanceof f.StoragePaymentRequired,
  );
  assert.equal(f.calls.uploads, 0);
});

test("without in-app top-ups, short credits point to Turbo's site", async () => {
  const f = fixture({ bytesRemaining: 0 });
  const { quote } = await f
    .uploadArweaveRules("{}\n", f.wallet)
    .catch((e) => e);
  await assert.rejects(
    f.uploadArweaveRules("{}\n", f.wallet, { approved: quote }),
    /turbo\.ar\.io/,
  );
  assert.equal(f.calls.transactions, 0);
  assert.equal(f.calls.uploads, 0);
});

test("an approved top-up signs one transfer to Turbo, then uploads once", async () => {
  const f = fixture({ bytesRemaining: 0 });
  const { quote } = await f
    .uploadArweaveRules("{}\n", f.wallet)
    .catch((e) => e);
  const payment = { approved: quote, topUpEnabled: true };
  await f.uploadArweaveRules("{}\n", f.wallet, payment);
  assert.deepEqual(f.calls.topUps, ["12000"]);
  assert.equal(f.calls.transactions, 1);
  assert.equal(f.calls.uploads, 1);
});

test("a top-up is never sent twice while credits are pending", async () => {
  const f = fixture({ bytesRemaining: 0, credited: false });
  const { quote } = await f
    .uploadArweaveRules("{}\n", f.wallet)
    .catch((e) => e);
  const payment = { approved: quote, topUpEnabled: true };
  for (let attempt = 0; attempt < 2; attempt++)
    await assert.rejects(
      f.uploadArweaveRules("{}\n", f.wallet, payment),
      /still being credited/,
    );
  assert.deepEqual(f.calls.topUps, ["12000"]);
  assert.equal(f.calls.uploads, 0);
});

test("a top-up transaction to another address or for more is refused", async () => {
  for (const options of [
    { topUpTarget: PublicKey.default.toBase58() },
    { topUpExtra: 1 },
  ]) {
    const f = fixture({ bytesRemaining: 0, ...options });
    const { quote } = await f
      .uploadArweaveRules("{}\n", f.wallet)
      .catch((e) => e);
    await assert.rejects(
      f.uploadArweaveRules("{}\n", f.wallet, {
        approved: quote,
        topUpEnabled: true,
      }),
      /Refused an unexpected storage payment/,
    );
    assert.equal(f.calls.transactions, 0);
    assert.equal(f.calls.uploads, 0);
  }
});

test("gateway verification rejects changed bytes and honors navigation cancellation", async () => {
  const f = fixture({ response: "{}" });
  await assert.rejects(
    f.verifyArweaveRules({ id: UPLOAD_ID, content: "{}\n" }),
    /incomplete/,
  );
  const mismatch = fixture({ response: "[]\n" });
  await assert.rejects(
    mismatch.verifyArweaveRules({ id: UPLOAD_ID, content: "{}\n" }),
    /do not match/,
  );
  const canceled = fixture({ signalCheck: true }),
    controller = new AbortController();
  controller.abort();
  await assert.rejects(
    canceled.verifyArweaveRules(
      { id: UPLOAD_ID, content: "{}\n" },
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
  assert.equal(receipt.uri, `ar://${UPLOAD_ID}`);
  assert.equal(receipt.size, evidence.byteLength);
  await f.verifyArweaveEvidence(receipt, evidence);
});

test("evidence verification rejects changed bytes and waits for a delayed gateway", async () => {
  const changed = fixture({ response: '{"source":"y"}\n' });
  await assert.rejects(
    changed.verifyArweaveEvidence({ id: UPLOAD_ID }, evidence),
    /does not match/,
  );
  const delayed = fixture({ responses: [404, '{"source":"x"}\n'] });
  await delayed.verifyArweaveEvidence({ id: UPLOAD_ID }, evidence);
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
