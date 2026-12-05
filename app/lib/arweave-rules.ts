/** Browser uploads use the signer's message signature; no private key or API
 * route. Uploads are free within Turbo's allowance. Past it, the creator pays:
 * the app shows the cost first, then uses the wallet's Turbo credits or, on
 * mainnet builds, an approved SOL top-up. */
import {
  SystemInstruction,
  SystemProgram,
  type PublicKey,
  type Transaction,
} from "@solana/web3.js";
import { MAX_RULES_UPLOAD_BYTES } from "./prediction-rules-draft";
import { ARWEAVE_ID } from "./arweave-read";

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
  /** Used only for an approved SOL top-up. */
  signTransaction?: <T extends Transaction>(transaction: T) => Promise<T>;
};

/** In-app top-ups pay Turbo in SOL on Solana mainnet, so only mainnet builds
 * enable them. Elsewhere the creator buys credits on Turbo's site. */
export const STORAGE_TOP_UP_ENABLED =
  process.env.NEXT_PUBLIC_STORAGE_TOP_UP_ENABLED === "true";
export const TURBO_CREDITS_URL = "https://turbo.ar.io";
/** Data item headers and tags, on top of the file bytes. */
const ITEM_OVERHEAD_BYTES = 4096;
/** Price probe for SOL: 0.001 SOL. */
const PROBE_LAMPORTS = BigInt(1_000_000);

/** The cost of an upload that the free allowance does not cover. Amounts are
 * integer strings: winc (Turbo credits) and lamports. */
export interface StorageQuote {
  owner: string;
  bytes: number;
  costWinc: string;
  balanceWinc: string;
  /** SOL to top up when the balance is short, with a 20% margin; else null. */
  topUpLamports: string | null;
}
/** Thrown before anything is signed when an upload is not free. The caller
 * shows the quote and retries with it approved. */
export class StoragePaymentRequired extends Error {
  constructor(readonly quote: StorageQuote) {
    super("This upload is not covered by Turbo's free allowance.");
    this.name = "StoragePaymentRequired";
  }
}
export interface UploadPayment {
  /** A quote the user accepted; the upload stops again if the price rose. */
  approved?: StorageQuote | null;
  topUpEnabled?: boolean;
}
export const RULES_GATEWAY = "https://turbo-gateway.com/raw/";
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

async function turboClient(
  wallet: Signer,
  payment: { target: string; lamports: bigint } | null,
) {
  const { TurboFactory } = await import("@ardrive/turbo-sdk/web");
  return TurboFactory.authenticated({
    token: "solana",
    walletAdapter: {
      publicKey: wallet.publicKey,
      signMessage: wallet.signMessage,
      signTransaction: async <T extends Transaction>(transaction: T) => {
        if (!payment || !wallet.signTransaction)
          throw new Error("Storage uploads cannot authorize Solana payments");
        assertTopUp(transaction, wallet.publicKey, payment);
        return wallet.signTransaction(transaction);
      },
    },
  });
}

/** The only transaction a top-up may sign: one SOL transfer from the wallet
 * to Turbo, no larger than the approved amount. */
function assertTopUp(
  transaction: Transaction,
  from: PublicKey,
  { target, lamports }: { target: string; lamports: bigint },
) {
  const [instruction, ...rest] = transaction.instructions;
  const transfer =
    instruction &&
    !rest.length &&
    instruction.programId.equals(SystemProgram.programId) &&
    SystemInstruction.decodeInstructionType(instruction) === "Transfer"
      ? SystemInstruction.decodeTransfer(instruction)
      : null;
  if (
    !transfer ||
    !transaction.feePayer?.equals(from) ||
    !transfer.fromPubkey.equals(from) ||
    transfer.toPubkey.toBase58() !== target ||
    transfer.lamports > lamports
  )
    throw new Error("Refused an unexpected storage payment transaction");
}

const covers = (approved: StorageQuote, quote: StorageQuote) =>
  approved.owner === quote.owner &&
  approved.bytes === quote.bytes &&
  BigInt(quote.costWinc) <= BigInt(approved.costWinc) &&
  (quote.topUpLamports === null ||
    (approved.topUpLamports !== null &&
      BigInt(quote.topUpLamports) <= BigInt(approved.topUpLamports)));

/** Null when the free allowance covers `size` bytes; otherwise the cost, the
 * wallet's credits and any SOL top-up needed. Reads only; signs nothing. */
export async function storageQuote(
  size: number,
  wallet: Signer,
): Promise<StorageQuote | null> {
  const turbo = await turboClient(wallet, null);
  const { bytesRemaining } = await turbo.getFreeStatus();
  if (
    bytesRemaining !== null &&
    (!Number.isSafeInteger(bytesRemaining) || bytesRemaining < 0)
  )
    throw new Error("Turbo returned an invalid upload allowance");
  // Advisory: the allowance is not reserved and can change before upload.
  if (bytesRemaining === null || bytesRemaining >= size + ITEM_OVERHEAD_BYTES)
    return null;
  const bytes = size + ITEM_OVERHEAD_BYTES;
  const [[price], balance] = await Promise.all([
    turbo.getUploadCosts({ bytes: [bytes] }),
    turbo.getBalance(),
  ]);
  const cost = BigInt(price.winc),
    credits = BigInt(balance.winc);
  if (cost <= BigInt(0) || credits < BigInt(0))
    throw new Error("Turbo returned an invalid storage price");
  let topUpLamports: string | null = null;
  if (credits < cost) {
    const { winc } = await turbo.getWincForToken({
      tokenAmount: PROBE_LAMPORTS.toString(),
    });
    const perProbe = BigInt(winc);
    if (perProbe <= BigInt(0))
      throw new Error("Turbo returned an invalid SOL price");
    const lamports =
      ((cost - credits) * PROBE_LAMPORTS + perProbe - BigInt(1)) / perProbe;
    topUpLamports = ((lamports * BigInt(12)) / BigInt(10)).toString();
  }
  return {
    owner: wallet.publicKey.toBase58(),
    bytes,
    costWinc: cost.toString(),
    balanceWinc: credits.toString(),
    topUpLamports,
  };
}

/** Owners with a top-up sent in this session, so a retry while the credits
 * are still pending never pays twice. */
const toppedUp = new Map<string, number>();

/** Uploads `file` signed by the wallet's message signature. The SDK is
 * lazy-loaded. Past the free allowance it throws `StoragePaymentRequired`
 * until the caller passes an approved quote that still covers the price. A
 * cancelled `signal` stops before anything is signed. */
async function upload(
  file: File,
  documentType: string,
  wallet: Signer,
  signal?: AbortSignal,
  {
    approved = null,
    topUpEnabled = STORAGE_TOP_UP_ENABLED,
  }: UploadPayment = {},
) {
  signal?.throwIfAborted();
  const quote = await storageQuote(file.size, wallet);
  if (quote) {
    if (!approved || !covers(approved, quote))
      throw new StoragePaymentRequired(quote);
    if (quote.topUpLamports !== null) {
      const sent = toppedUp.get(quote.owner);
      if (sent && Date.now() - sent < 10 * 60_000)
        throw new Error(
          "Your Turbo top-up is still being credited. Retry in a minute.",
        );
      if (!topUpEnabled || !wallet.signTransaction)
        throw new Error(
          "Not enough Turbo credits for this upload. Buy credits for this wallet at turbo.ar.io, then retry.",
        );
      signal?.throwIfAborted();
      const lamports = BigInt(approved.topUpLamports!);
      const target = (
        await (await turboClient(wallet, null)).getTurboCryptoWallets()
      ).solana;
      const payer = await turboClient(wallet, { target, lamports });
      await payer.topUpWithTokens({ tokenAmount: lamports.toString() });
      toppedUp.set(quote.owner, Date.now());
      const funded = await storageQuote(file.size, wallet);
      if (funded?.topUpLamports)
        throw new Error(
          "Your Turbo top-up is still being credited. Retry in a minute.",
        );
    }
  }
  signal?.throwIfAborted();
  const turbo = await turboClient(wallet, null);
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
  payment?: UploadPayment,
): Promise<ArweaveRulesUpload> {
  const file = new File([content], "prediction-rules.json", {
    type: "application/json",
  });
  if (file.size > MAX_RULES_UPLOAD_BYTES)
    throw new Error("Rules exceed the 64 KiB upload limit");
  const receipt = await upload(
    file,
    "Prediction-Market-Rules",
    wallet,
    undefined,
    payment,
  );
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
  payment?: UploadPayment,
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
    payment,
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
