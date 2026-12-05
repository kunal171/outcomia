/** Browser uploads use the signer's message signature; no private key or API route. */
import type { PublicKey } from "@solana/web3.js";
import { MAX_RULES_UPLOAD_BYTES } from "./prediction-rules-draft";

export interface ArweaveRulesUpload {
  id: string;
  uri: string;
  content: string;
  owner: string;
  receipt: unknown;
}
/** An evidence file stored on Arweave; `sha256` is what the proposal commits to. */
export interface ArweaveEvidenceUpload {
  id: string;
  uri: string;
  sha256: number[];
  size: number;
  contentType: string;
  owner: string;
  receipt: unknown;
}
type Signer = {
  publicKey: PublicKey;
  signMessage: (message: Uint8Array) => Promise<Uint8Array>;
};
export const RULES_GATEWAY = "https://turbo-gateway.com/raw/";
const ARWEAVE_ID = /^[A-Za-z0-9_-]{43}$/;
/** Below Turbo's free 100 KiB per item, leaving room for headers and tags. */
export const MAX_EVIDENCE_UPLOAD_BYTES = 96 * 1024;
/** Evidence file types the app uploads and later shows or links. */
export const EVIDENCE_TYPES = [
  "application/json",
  "text/plain",
  "application/pdf",
  "image/png",
  "image/jpeg",
  "image/webp",
];

type Messages = { mismatch: string; incomplete: string; failed: string };
const RULES_MESSAGES: Messages = {
  mismatch:
    "Uploaded rules do not match the reviewed JSON. Market creation stopped.",
  incomplete: "Uploaded rules are incomplete. Market creation stopped.",
  failed: "Rules uploaded, but gateway verification failed",
};
const EVIDENCE_MESSAGES: Messages = {
  mismatch: "Uploaded evidence does not match the chosen file.",
  incomplete: "Uploaded evidence is incomplete.",
  failed: "Evidence uploaded, but gateway verification failed",
};

/** Exact-byte comparison against the gateway copy of `id`. Gateway
 * availability is not proof of final Arweave block inclusion. A mismatch is
 * an error; a new upload is never used to hide failed verification. */
async function verifyBytes(
  id: string,
  expected: Uint8Array,
  messages: Messages,
  signal?: AbortSignal,
): Promise<void> {
  if (!ARWEAVE_ID.test(id)) throw new Error("Invalid Arweave upload ID");
  for (let attempt = 0; attempt < 3; attempt++) {
    const response = await fetch(`${RULES_GATEWAY}${id}`, {
      cache: "no-store",
      signal: signal
        ? AbortSignal.any([signal, AbortSignal.timeout(12000)])
        : AbortSignal.timeout(12000),
    });
    if (response.status === 404 && attempt < 2) {
      await new Promise((resolve) => setTimeout(resolve, 1500));
      continue;
    }
    if (!response.ok)
      throw new Error(
        `${messages.failed} (${response.status}). Retry to verify the same upload.`,
      );
    if (!response.body) throw new Error("The gateway returned no content");
    const reader = response.body.getReader();
    let offset = 0;
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        if (
          offset + value.byteLength > expected.byteLength ||
          value.some((byte, index) => byte !== expected[offset + index])
        )
          throw new Error(messages.mismatch);
        offset += value.byteLength;
      }
    } finally {
      await reader.cancel().catch(() => {});
    }
    if (offset !== expected.byteLength) throw new Error(messages.incomplete);
    return;
  }
}

/** Uploads `file` with Turbo's free allowance, signed by the wallet's message
 * signature. The SDK is lazy-loaded. No funding/top-up or Solana transaction
 * is allowed; Turbo makes the final storage-credit decision. A cancelled
 * `signal` stops before anything is signed. */
async function upload(
  file: File,
  documentType: string,
  wallet: Signer,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  const { TurboFactory } = await import("@ardrive/turbo-sdk/web");
  const turbo = TurboFactory.authenticated({
    token: "solana",
    walletAdapter: {
      publicKey: wallet.publicKey,
      signMessage: wallet.signMessage,
      signTransaction: async () => {
        throw new Error("Storage uploads cannot authorize Solana payments");
      },
    },
  });
  const { bytesRemaining } = await turbo.getFreeStatus();
  if (
    bytesRemaining !== null &&
    (!Number.isSafeInteger(bytesRemaining) || bytesRemaining < 0)
  )
    throw new Error("Turbo returned an invalid upload allowance");
  // Keep the workflow within the small-file allowance. This does not reserve
  // quota: an IP/wallet allowance can change before acceptance.
  if (bytesRemaining !== null && bytesRemaining < file.size + 4096)
    throw new Error(
      "Turbo's free upload allowance is unavailable. No top-up or upload was made.",
    );
  signal?.throwIfAborted();
  const receipt = await turbo.uploadFile({
    file,
    signal: signal
      ? AbortSignal.any([signal, AbortSignal.timeout(60000)])
      : AbortSignal.timeout(60000),
    dataItemOpts: {
      tags: [
        { name: "Content-Type", value: file.type },
        { name: "App-Name", value: "Outcomia" },
        { name: "Document-Type", value: documentType },
        { name: "Schema-Version", value: "1" },
      ],
    },
  });
  if (!ARWEAVE_ID.test(receipt.id))
    throw new Error("Turbo returned an invalid upload ID");
  return receipt;
}

/** Exact-byte comparison includes whitespace and the trailing newline. */
export function verifyArweaveRules(
  upload: Pick<ArweaveRulesUpload, "id" | "content">,
  signal?: AbortSignal,
): Promise<void> {
  const expected = new TextEncoder().encode(upload.content);
  if (expected.byteLength > MAX_RULES_UPLOAD_BYTES)
    return Promise.reject(new Error("Rules exceed the upload limit"));
  return verifyBytes(upload.id, expected, RULES_MESSAGES, signal);
}

/** Inputs: reviewed JSON and the connected creator's message signer.
 * Returns the accepted upload receipt. It is saved before gateway verification,
 * so a delayed gateway or rejected market transaction can reuse the same item.
 */
export async function uploadArweaveRules(
  content: string,
  wallet: Signer,
): Promise<ArweaveRulesUpload> {
  const file = new File([content], "prediction-rules.json", {
    type: "application/json",
  });
  if (file.size > MAX_RULES_UPLOAD_BYTES)
    throw new Error("Rules exceed the 64 KiB upload limit");
  const receipt = await upload(file, "Prediction-Market-Rules", wallet);
  return {
    id: receipt.id,
    uri: `ar://${receipt.id}`,
    content,
    owner: wallet.publicKey.toBase58(),
    receipt,
  };
}

/** SHA-256 of the exact bytes, as a proposal stores it. */
export async function evidenceHash(bytes: Uint8Array): Promise<number[]> {
  return [
    ...new Uint8Array(
      await crypto.subtle.digest("SHA-256", Uint8Array.from(bytes).buffer),
    ),
  ];
}
export const hashHex = (hash: number[]) =>
  hash.map((b) => b.toString(16).padStart(2, "0")).join("");

/** Checks an evidence file before upload: size and type. */
export function evidenceIssue(size: number, contentType: string) {
  if (size === 0) return "The evidence file is empty.";
  if (size > MAX_EVIDENCE_UPLOAD_BYTES)
    return "Evidence files can be at most 96 KB. Upload a larger file elsewhere and use its reference.";
  if (!EVIDENCE_TYPES.includes(contentType))
    return "Use a JSON, text, PDF, PNG, JPEG or WebP evidence file.";
  return null;
}

/** Uploads the exact evidence bytes; returns the receipt with their hash. */
export async function uploadArweaveEvidence(
  bytes: Uint8Array,
  contentType: string,
  wallet: Signer,
  signal?: AbortSignal,
): Promise<ArweaveEvidenceUpload> {
  const issue = evidenceIssue(bytes.byteLength, contentType);
  if (issue) throw new Error(issue);
  const sha256 = await evidenceHash(bytes);
  const file = new File([Uint8Array.from(bytes)], "resolution-evidence", {
    type: contentType,
  });
  const receipt = await upload(
    file,
    "Prediction-Market-Evidence",
    wallet,
    signal,
  );
  return {
    id: receipt.id,
    uri: `ar://${receipt.id}`,
    sha256,
    size: bytes.byteLength,
    contentType,
    owner: wallet.publicKey.toBase58(),
    receipt,
  };
}

/** The gateway serves exactly the bytes that were hashed. */
export function verifyArweaveEvidence(
  upload: Pick<ArweaveEvidenceUpload, "id">,
  bytes: Uint8Array,
  signal?: AbortSignal,
): Promise<void> {
  return verifyBytes(upload.id, bytes, EVIDENCE_MESSAGES, signal);
}

/** Saved evidence uploads, by signer and hash, so a rejected or failed
 * proposal transaction reuses the same Arweave item instead of uploading
 * again. Only the public receipt is stored. */
const receiptKey = (owner: string, sha256: number[]) =>
  `outcomia:evidence-upload:${owner}:${hashHex(sha256)}`;
export function saveEvidenceUpload(
  upload: ArweaveEvidenceUpload,
  storage: Pick<Storage, "setItem"> | null = globalThis.localStorage ?? null,
) {
  try {
    storage?.setItem(
      receiptKey(upload.owner, upload.sha256),
      JSON.stringify(upload),
    );
  } catch {
    /* Storage full or disabled: the receipt stays in memory only. */
  }
}
export function savedEvidenceUpload(
  owner: string,
  sha256: number[],
  storage: Pick<Storage, "getItem"> | null = globalThis.localStorage ?? null,
): ArweaveEvidenceUpload | null {
  try {
    const raw = storage?.getItem(receiptKey(owner, sha256));
    if (!raw) return null;
    const saved = JSON.parse(raw) as ArweaveEvidenceUpload;
    return saved.owner === owner &&
      ARWEAVE_ID.test(saved.id) &&
      saved.uri === `ar://${saved.id}` &&
      hashHex(saved.sha256) === hashHex(sha256)
      ? saved
      : null;
  } catch {
    return null;
  }
}
