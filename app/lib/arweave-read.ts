/** Reads a published document and accepts it only when its bytes match the
 * on-chain SHA-256. An `ar://` reference is tried on several gateways, so one
 * gateway being down or serving other bytes does not hide the document. */

/** Read-only Arweave gateways, in order. `/raw/<id>` serves the exact bytes
 * without the sandbox-subdomain redirect, so the CSP lists only these hosts. */
export const ARWEAVE_GATEWAYS = [
  "https://arweave.net",
  "https://turbo-gateway.com",
  "https://ar-io.dev",
];

/** An Arweave ID is 32 bytes in unpadded base64url: 43 characters, the last
 * of which carries 2 unused bits that must be zero. No upload has any other
 * ID, and arweave.net's GraphQL fails on one. */
export const ARWEAVE_ID = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;

/** The ID in an `ar://` reference, or null. */
export function arweaveId(reference: string): string | null {
  const id = reference.startsWith("ar://") ? reference.slice(5) : "";
  return ARWEAVE_ID.test(id) ? id : null;
}

/** Where to read a reference: each gateway for `ar://`, the URL itself for
 * HTTPS, nothing for anything else. */
export function documentReadUrls(reference: string): string[] {
  const id = arweaveId(reference);
  if (id) return ARWEAVE_GATEWAYS.map((gateway) => `${gateway}/raw/${id}`);
  try {
    const url = new URL(reference);
    return url.protocol === "https:" ? [url.href] : [];
  } catch {
    return [];
  }
}

export type DocumentRead =
  | { state: "verified"; bytes: Uint8Array }
  /** Every copy that loaded had other bytes; `bytes` is the first one. */
  | { state: "mismatch"; bytes: Uint8Array }
  | { state: "too-large" }
  | { state: "unreachable" };

const hex = (bytes: ArrayLike<number>) =>
  Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");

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

/** Tries each URL in turn and stops at the first copy matching `hash`.
 * A cancelled `signal` stops the reads with its reason. */
export async function readVerifiedDocument(
  urls: string[],
  hash: ArrayLike<number>,
  limit: number,
  transport: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<DocumentRead> {
  const expected = hex(hash);
  let mismatch: Uint8Array | null = null;
  let tooLarge = false;
  for (const url of urls) {
    let bytes: Uint8Array | null;
    try {
      signal?.throwIfAborted();
      const timeout = AbortSignal.timeout(15000);
      const response = await transport(url, {
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        continue;
      }
      bytes = await readCapped(response, limit);
    } catch (error) {
      if (signal?.aborted) throw error;
      // Network failure, timeout or a host that blocks in-browser reads.
      continue;
    }
    if (!bytes) {
      tooLarge = true;
      continue;
    }
    const digest = new Uint8Array(
      await crypto.subtle.digest("SHA-256", Uint8Array.from(bytes).buffer),
    );
    if (hex(digest) === expected) return { state: "verified", bytes };
    mismatch ??= bytes;
  }
  if (mismatch) return { state: "mismatch", bytes: mismatch };
  return tooLarge ? { state: "too-large" } : { state: "unreachable" };
}
