/** Optional indexer batch queries. The app can ship before the indexer that
 * serves a new query, and a batch query can refuse a request (for example a
 * book over its row cap). Either way the caller's existing reads still work,
 * so a failed batch query falls back to them and is not retried for a while. */

/** How long to skip a batch query after it failed. */
export const OPTIONAL_QUERY_COOLDOWN_MS = 60_000;

export type OptionalQuery = <T>(
  batch: () => Promise<T>,
  fallback: () => Promise<T>,
) => Promise<T>;

/** By name, not instanceof: a fetch abort is a DOMException in browsers. */
const isAbort = (error: unknown) =>
  (error as { name?: unknown } | null)?.name === "AbortError";

/** A runner that tries `batch` first and falls back to `fallback` on any
 * failure except an abort, skipping `batch` for `cooldownMs` afterwards. */
export function createOptionalQuery(
  cooldownMs: number = OPTIONAL_QUERY_COOLDOWN_MS,
  now: () => number = Date.now,
): OptionalQuery {
  let skipUntil = 0;
  return async (batch, fallback) => {
    if (now() < skipUntil) return fallback();
    try {
      return await batch();
    } catch (error) {
      if (isAbort(error)) throw error;
      skipUntil = now() + cooldownMs;
      return fallback();
    }
  };
}
