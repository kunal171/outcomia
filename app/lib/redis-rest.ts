export function redisConfig(): { url: string; token: string } | null {
  const url = process.env.UPSTASH_REDIS_REST_URL?.trim().replace(/\/$/, "");
  const token = process.env.UPSTASH_REDIS_REST_TOKEN?.trim();
  return url && token ? { url, token } : null;
}

/** Runs Redis commands in one round trip; null when Redis is not set up or
 * does not answer within a second. */
export async function redis(
  commands: (string | number)[][],
): Promise<unknown[] | null> {
  const config = redisConfig();
  if (!config) return null;
  try {
    const response = await fetch(`${config.url}/pipeline`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${config.token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(commands),
      cache: "no-store",
      signal: AbortSignal.timeout(1000),
    });
    if (!response.ok) return null;
    const results = (await response.json()) as {
      result?: unknown;
      error?: string;
    }[];
    return results.map((r) => (r.error ? null : r.result));
  } catch {
    return null;
  }
}
