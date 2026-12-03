/** Fetches a market's published rules and checks them against the on-chain
 * SHA-256. Cached per URL and hash, so the rules dialog and the price panel
 * share one download. */
import { rulesDocumentUrl } from "./prediction-display";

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
  const url = rulesDocumentUrl(uri);
  if (!url) return Promise.reject(new Error("No rules document"));
  const key = `${url}#${hex(rulesHash)}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const loading = (async () => {
    const response = await transport(url);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength > MAX_RULES_DISPLAY_BYTES)
      throw new Error(RULES_TOO_LARGE);
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
    const doc: unknown = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(bytes),
    );
    return { doc, verified: hex(digest) === hex(rulesHash) };
  })();
  cache.set(key, loading);
  loading.catch(() => cache.delete(key));
  return loading;
}
