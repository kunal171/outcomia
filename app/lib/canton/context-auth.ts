/** Who may ask for Canton registry context (issue #127): only a signed-in
 * session whose linked Canton parties include the requested party, and at
 * most CONTEXT_LIMIT requests per party per minute. */
import { clientIdentityHeaders } from "../graphql/proxy";

/** Context requests one party may make per minute. */
export const CONTEXT_LIMIT = 30;

/** The Canton parties linked to the caller's indexer session, or null when
 * there is no session or the indexer can't be asked. */
export async function sessionParties(
  request: Request,
  env: Record<string, string | undefined>,
  transport: typeof fetch = fetch,
): Promise<string[] | null> {
  const cookie = request.headers.get("cookie");
  if (!cookie || !env.INDEXER_API_URL) return null;
  try {
    const base = new URL(env.INDEXER_API_URL);
    if (!["http:", "https:"].includes(base.protocol) || base.username || base.password)
      return null;
    const response = await transport(
      new URL("auth/me", `${base.href.replace(/\/$/, "")}/`),
      {
        headers: {
          cookie,
          origin: new URL(request.url).origin,
          ...clientIdentityHeaders(request, env.INDEXER_PROXY_SECRET),
        },
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.timeout(5000),
      },
    );
    if (!response.ok) return null;
    const session = (await response.json()) as { parties?: unknown } | null;
    return Array.isArray(session?.parties)
      ? session.parties.filter((p): p is string => typeof p === "string")
      : null;
  } catch {
    return null;
  }
}

const local = new Map<string, { count: number; until: number }>();

/** Counts one context request for `party`. Shared across instances in
 * Upstash when it is configured; per instance otherwise or if Upstash fails. */
export async function allowContextRequest(
  party: string,
  env: Record<string, string | undefined>,
  transport: typeof fetch = fetch,
  now: () => number = Date.now,
): Promise<boolean> {
  const minute = Math.floor(now() / 60_000);
  const url = env.UPSTASH_REDIS_REST_URL?.trim().replace(/\/$/, "");
  const token = env.UPSTASH_REDIS_REST_TOKEN?.trim();
  if (url && token) {
    try {
      const response = await transport(url, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify([
          "EVAL",
          'local n = redis.call("INCR", KEYS[1]) if n == 1 then redis.call("EXPIRE", KEYS[1], 60) end return n',
          "1",
          `outcomia:canton-context:${minute}:${party}`,
        ]),
        cache: "no-store",
        signal: AbortSignal.timeout(500),
      });
      if (response.ok) {
        const { result } = (await response.json()) as { result?: unknown };
        if (Number.isFinite(Number(result))) return Number(result) <= CONTEXT_LIMIT;
      }
    } catch {
      // Fall through to the per-instance count.
    }
  }
  const key = `${minute}:${party}`;
  const entry = local.get(key) ?? { count: 0, until: (minute + 1) * 60_000 };
  entry.count += 1;
  local.set(key, entry);
  if (local.size > 10_000)
    for (const [k, v] of local) if (v.until <= now()) local.delete(k);
  return entry.count <= CONTEXT_LIMIT;
}
