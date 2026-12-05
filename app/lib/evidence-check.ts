/** Fetches a proposal's evidence and checks it against the on-chain SHA-256.
 * The bytes are only hashed. Verified JSON can be shown as text; any other
 * file is only ever linked, never rendered in the page. */
import { documentReadUrls, readVerifiedDocument } from "./arweave-read";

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
  urls: string[],
  hash: ArrayLike<number>,
  transport: typeof fetch,
): Promise<EvidenceCheck> {
  const read = await readVerifiedDocument(
    urls,
    hash,
    MAX_EVIDENCE_CHECK_BYTES,
    transport,
  );
  if (read.state === "verified")
    return { state: "verified", json: jsonPreview(read.bytes) };
  if (read.state === "mismatch") return { state: "mismatch" };
  return unavailable(read.state);
}

const cache = new Map<string, Promise<EvidenceCheck>>();

/** Checked once per reference and hash. An unavailable result is not kept,
 * so the next view tries again. */
export function checkEvidence(
  uri: string,
  hash: ArrayLike<number>,
  transport: typeof fetch = fetch,
): Promise<EvidenceCheck> {
  const urls = documentReadUrls(uri);
  if (!urls.length) return Promise.resolve(unavailable("unsupported"));
  const key = `${uri}#${hex(hash)}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const loading = check(urls, hash, transport).catch(() =>
    unavailable("unreachable"),
  );
  cache.set(key, loading);
  void loading.then((result) => {
    if (result.state === "unavailable") cache.delete(key);
  });
  return loading;
}
