/** Caps on calls that reach CoinGecko (cache misses only), so the API key's
 * quota can't be drained by requests for many different coins or hours.
 *
 * - Per instance: at most `perMinute` upstream calls a minute.
 * - Shared: at most `perDay` a UTC day across every instance, counted in the
 *   Upstash store the RPC proxy already uses. It fails open (the per-instance
 *   cap still applies) when Redis errors or takes over 300 ms. */

export type UpstreamBudget = () => Promise<boolean>;

export const DEFAULT_CALLS_PER_MINUTE = 60;
export const DEFAULT_CALLS_PER_DAY = 10_000;

export function localBudget(
  perMinute = DEFAULT_CALLS_PER_MINUTE,
  now: () => number = Date.now,
) {
  let minute = -1;
  let used = 0;
  return (): boolean => {
    const current = Math.floor(now() / 60_000);
    if (current !== minute) {
      minute = current;
      used = 0;
    }
    if (used >= perMinute) return false;
    used += 1;
    return true;
  };
}

const DAILY_SCRIPT = `
local n = redis.call("INCR", KEYS[1])
if n == 1 then redis.call("EXPIRE", KEYS[1], 172800) end
return n
`;

/** True while today's shared count is within `perDay`; null when unknown. */
export function upstashDailyBudget(
  url: string,
  token: string,
  perDay = DEFAULT_CALLS_PER_DAY,
  fetcher: typeof fetch = fetch,
  now: () => number = Date.now,
) {
  return async (): Promise<boolean | null> => {
    const day = Math.floor(now() / 86_400_000);
    try {
      const response = await fetcher(url, {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify([
          "EVAL",
          DAILY_SCRIPT,
          "1",
          `outcomia:coingecko:${day}`,
        ]),
        cache: "no-store",
        signal: AbortSignal.timeout(300),
      });
      if (!response.ok) return null;
      const { result } = (await response.json()) as { result?: unknown };
      const count = Number(result);
      return Number.isFinite(count) ? count <= perDay : null;
    } catch {
      return null;
    }
  };
}

export function upstreamBudget(
  local: () => boolean,
  shared?: () => Promise<boolean | null>,
): UpstreamBudget {
  return async () => {
    if (!local()) return false;
    return shared ? (await shared()) !== false : true;
  };
}

type Env = Record<string, string | undefined>;

const positive = (value: string | undefined, fallback: number) => {
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 ? n : fallback;
};

/** The budget from the environment: COINGECKO_CALLS_PER_MINUTE (per
 * instance) and COINGECKO_CALLS_PER_DAY (shared, needs Upstash). */
export function budgetFromEnv(env: Env): UpstreamBudget {
  const url = env.UPSTASH_REDIS_REST_URL?.trim().replace(/\/$/, "");
  const token = env.UPSTASH_REDIS_REST_TOKEN?.trim();
  return upstreamBudget(
    localBudget(
      positive(env.COINGECKO_CALLS_PER_MINUTE, DEFAULT_CALLS_PER_MINUTE),
    ),
    url && token
      ? upstashDailyBudget(
          url,
          token,
          positive(env.COINGECKO_CALLS_PER_DAY, DEFAULT_CALLS_PER_DAY),
        )
      : undefined,
  );
}
