/** Fetches a proposal's evidence and checks it against the on-chain SHA-256.
 * The bytes are only hashed. Verified JSON can be shown as text; any other
 * file is only ever linked, never rendered in the page. */
import { rulesDocumentUrl } from "./prediction-display";

/** Larger files are not downloaded; their hash can be checked offline. */
export const MAX_EVIDENCE_CHECK_BYTES = 5 * 1024 * 1024;
/** Verified JSON up to this size is shown as text. */
export const MAX_EVIDENCE_PREVIEW_BYTES = 64 * 1024;

export type EvidenceCheck =
  | { state: "verified"; json: string | null }
  | { state: "mismatch" }
  | {
      state: "unavailable";
      /** `unsupported`: not an ar:// or HTTPS reference. */
      reason: "unsupported" | "too-large" | "unreachable";
    };

const hex = (bytes: ArrayLike<number>) =>
  Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");

const unavailable = (
  reason: "unsupported" | "too-large" | "unreachable",
): EvidenceCheck => ({ state: "unavailable", reason });

/** Reads at most `limit` bytes; null when the body is larger. */
async function readCapped(
  response: Response,
  limit: number,
): Promise<Uint8Array | null> {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > limit) {
    await response.body?.cancel().catch(() => {});
    return null;
  }
  if (!response.body) return new Uint8Array(await response.arrayBuffer());
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) return null;
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

/** Pretty JSON text for small UTF-8 JSON files, otherwise null. */
function jsonPreview(bytes: Uint8Array): string | null {
  if (bytes.byteLength > MAX_EVIDENCE_PREVIEW_BYTES) return null;
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return null;
  }
}

async function check(
  url: string,
  hash: ArrayLike<number>,
  transport: typeof fetch,
): Promise<EvidenceCheck> {
  let response: Response;
  try {
    response = await transport(url, { signal: AbortSignal.timeout(20000) });
  } catch {
    // Network failure, timeout or a host that blocks in-browser reads.
    return unavailable("unreachable");
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    return unavailable("unreachable");
  }
  let bytes: Uint8Array | null;
  try {
    bytes = await readCapped(response, MAX_EVIDENCE_CHECK_BYTES);
  } catch {
    return unavailable("unreachable");
  }
  if (!bytes) return unavailable("too-large");
  const digest = new Uint8Array(
    await crypto.subtle.digest("SHA-256", Uint8Array.from(bytes).buffer),
  );
  if (hex(digest) !== hex(hash)) return { state: "mismatch" };
  return { state: "verified", json: jsonPreview(bytes) };
}

const cache = new Map<string, Promise<EvidenceCheck>>();

/** Checked once per reference and hash. An unavailable result is not kept,
 * so the next view tries again. */
export function checkEvidence(
  uri: string,
  hash: ArrayLike<number>,
  transport: typeof fetch = fetch,
): Promise<EvidenceCheck> {
  const url = rulesDocumentUrl(uri);
  if (!url) return Promise.resolve(unavailable("unsupported"));
  const key = `${url}#${hex(hash)}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const loading = check(url, hash, transport).catch(() =>
    unavailable("unreachable"),
  );
  cache.set(key, loading);
  void loading.then((result) => {
    if (result.state === "unavailable") cache.delete(key);
  });
  return loading;
}
