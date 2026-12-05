/** Fetches a market's published rules and checks them against the on-chain
 * SHA-256, trying each Arweave gateway until a copy matches. Cached per
 * reference and hash, so the rules dialog and the price panel share one
 * download. */
import { documentReadUrls, readVerifiedDocument } from "./arweave-read";

export const MAX_RULES_DISPLAY_BYTES = 128 * 1024;
export const RULES_TOO_LARGE = "rules-too-large";

export interface LoadedRules {
  doc: unknown;
  /** True only when the bytes hash to the market's committed rules hash. */
  verified: boolean;
}

const hex = (bytes: ArrayLike<number>) =>
  Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");

const cache = new Map<string, Promise<LoadedRules>>();

export function loadRulesDocument(
  uri: string,
  rulesHash: ArrayLike<number>,
  transport: typeof fetch = fetch,
): Promise<LoadedRules> {
  const urls = documentReadUrls(uri);
  if (!urls.length) return Promise.reject(new Error("No rules document"));
  const key = `${uri}#${hex(rulesHash)}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const loading = (async () => {
    const read = await readVerifiedDocument(
      urls,
      rulesHash,
      MAX_RULES_DISPLAY_BYTES,
      transport,
    );
    if (read.state === "too-large") throw new Error(RULES_TOO_LARGE);
    if (read.state === "unreachable")
      throw new Error("No gateway served the document");
    // A mismatched copy is still shown, marked as not matching the hash.
    const doc: unknown = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(read.bytes),
    );
    return { doc, verified: read.state === "verified" };
  })();
  cache.set(key, loading);
  loading.catch(() => cache.delete(key));
  return loading;
}
