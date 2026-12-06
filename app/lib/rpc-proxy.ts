/** Server-side RPC forwarding. The upstream URL/key never becomes response data.
 * Small bounds protect the research endpoint; the per-instance limiter is not a
 * distributed quota. Signed broadcasts are forwarded once, without retry; a
 * backup endpoint only gets one the primary refused outright (mayFallBack). */
const METHODS = new Set([
  "getGenesisHash",
  "getSlot",
  "getBlockTime",
  "getVersion",
  "isBlockhashValid",
  "getRecentPrioritizationFees",
  "getAccountInfo",
  "getMultipleAccounts",
  "getProgramAccounts",
  "getTokenAccountsByOwner",
  "getBalance",
  "getLatestBlockhash",
  "getBlockHeight",
  "getSignatureStatuses",
  "getSignaturesForAddress",
  "getTransaction",
  "getFeeForMessage",
  "getMinimumBalanceForRentExemption",
  "sendTransaction",
  "simulateTransaction",
]);
interface Message {
  jsonrpc: string;
  id: string | number | null;
  method: string;
  params?: unknown[];
}
interface Config {
  endpoint: string;
  /** A second endpoint for requests the first one fails (see mayFallBack). */
  backup?: string | null;
  programId: string;
  fetcher?: typeof fetch;
  /** Counts `cost` requests for `peer` across every instance. Returns false
   * when the peer is over the shared limit, null when the store can't be
   * reached (the local limit still applies). */
  sharedLimit?: (peer: string, cost: number) => Promise<boolean | null>;
}
/** Requests one client may make in a 10 s window. */
export const RPC_WINDOW_LIMIT = 60;

/** Whether a request the primary RPC endpoint failed may go to the backup.
 * `status` is the primary's HTTP status, or null when it gave no answer.
 * A refused request (rate limit, rejected key) was never processed, so it
 * may always move. After a server error or no answer a signed transaction
 * may already be on its way, so then only reads move (`broadcast` false). */
export function mayFallBack(status: number | null, broadcast: boolean) {
  if (status === 429 || status === 401 || status === 403) return true;
  return !broadcast && (status === null || status >= 500);
}
const REQUEST_LIMIT = 64 * 1024,
  RESPONSE_LIMIT = 4 * 1024 * 1024;
let windowId = 0;
const peers = new Map<string, number>();
function reply(status: number, message: string, id: Message["id"] = null) {
  return Response.json(
    { jsonrpc: "2.0", id, error: { code: -32000, message } },
    {
      status,
      headers: {
        "Cache-Control": "no-store",
        ...(status === 429 ? { "Retry-After": "10" } : {}),
      },
    },
  );
}
async function boundedText(
  body: ReadableStream<Uint8Array> | null,
  limit: number,
) {
  if (!body) return "";
  const reader = body.getReader(),
    chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > limit) {
        await reader.cancel();
        throw new Error("size");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return new TextDecoder().decode(bytes);
}
function valid(input: unknown, programId: string): input is Message {
  if (!input || typeof input !== "object" || Array.isArray(input)) return false;
  const m = input as Message;
  if (
    m.jsonrpc !== "2.0" ||
    (!["string", "number"].includes(typeof m.id) && m.id !== null) ||
    !METHODS.has(m.method) ||
    (m.params !== undefined && !Array.isArray(m.params))
  )
    return false;
  const p = m.params ?? [];
  if (m.method === "getProgramAccounts" && p[0] !== programId) return false;
  if (
    m.method === "getMultipleAccounts" &&
    (!Array.isArray(p[0]) || p[0].length > 100)
  )
    return false;
  if (
    m.method === "getSignatureStatuses" &&
    (!Array.isArray(p[0]) || p[0].length > 100)
  )
    return false;
  if (m.method === "getSignaturesForAddress") {
    const config = p[1] as { limit?: number } | undefined;
    if (
      !config ||
      !Number.isInteger(config.limit) ||
      config.limit! < 1 ||
      config.limit! > 20
    )
      return false;
  }
  return true;
}
/** Forward only the app's RPC methods to a fixed devnet endpoint.
 * Inputs: POST request and server-only endpoint; errors stay generic and key-free.
 * Returns: bounded RPC JSON, preserving upstream HTTP throttling for client failover. */
export async function handleRpcProxy(
  request: Request,
  config: Config,
): Promise<Response> {
  if (request.method !== "POST") return reply(405, "POST required");
  const origin = request.headers.get("origin");
  if (origin) {
    try {
      if (new URL(origin).origin !== new URL(request.url).origin)
        return reply(403, "Origin not allowed");
    } catch {
      return reply(403, "Origin not allowed");
    }
  }
  if (!request.headers.get("content-type")?.includes("application/json"))
    return reply(415, "JSON required");
  const current = Math.floor(Date.now() / 10_000);
  if (current !== windowId) {
    windowId = current;
    peers.clear();
  }
  const peer =
    request.headers.get("x-real-ip") ??
    request.headers.get("x-forwarded-for")?.split(",")[0] ??
    "local";
  if (peers.size >= 10_000 && !peers.has(peer))
    return reply(429, "RPC busy; retry later");
  const count = (peers.get(peer) ?? 0) + 1;
  peers.set(peer, count);
  if (count > RPC_WINDOW_LIMIT) return reply(429, "RPC busy; retry later");
  let payload: unknown;
  try {
    payload = JSON.parse(await boundedText(request.body, REQUEST_LIMIT));
  } catch {
    return reply(400, "Invalid or oversized RPC request");
  }
  const batch = Array.isArray(payload) ? payload : [payload];
  if (
    batch.length < 1 ||
    batch.length > 25 ||
    !batch.every((m) => valid(m, config.programId))
  )
    return reply(400, "RPC method or parameters not allowed");
  const charged = (peers.get(peer) ?? 0) + batch.length - 1;
  peers.set(peer, charged);
  if (charged > RPC_WINDOW_LIMIT) return reply(429, "RPC busy; retry later");
  // The local count resets per serverless instance; the shared one doesn't.
  if ((await config.sharedLimit?.(peer, batch.length)) === false)
    return reply(429, "RPC busy; retry later");
  // Never accept an upstream URL from request data: this is not an open proxy.
  const allowed = (raw: string | null | undefined) => {
    if (!raw) return null;
    try {
      const url = new URL(raw);
      return url.protocol === "https:" &&
        ["devnet.helius-rpc.com", "api.devnet.solana.com"].includes(
          url.hostname,
        )
        ? url
        : null;
    } catch {
      return null;
    }
  };
  const primary = allowed(config.endpoint);
  if (!primary) return reply(503, "RPC not configured");
  const backup = allowed(config.backup);
  const upstreams = backup ? [primary, backup] : [primary];
  // Providers sometimes include the request URL in errors. Redact both
  // endpoints before returning any JSON.
  const secrets = upstreams
    .flatMap((u) => [u.toString(), u.searchParams.get("api-key")])
    .filter((s): s is string => !!s);
  const broadcast = batch.some(
    (m) => (m as Message).method === "sendTransaction",
  );
  for (const [i, endpoint] of upstreams.entries()) {
    const last = i === upstreams.length - 1;
    let response: Response;
    try {
      response = await (config.fetcher ?? fetch)(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        cache: "no-store",
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      if (!last && mayFallBack(null, broadcast)) continue;
      return reply(503, "RPC upstream unavailable");
    }
    if (!response.ok) {
      if (!last && mayFallBack(response.status, broadcast)) continue;
      return reply(
        response.status === 429 ? 429 : 503,
        "RPC upstream unavailable",
      );
    }
    try {
      let text = await boundedText(response.body, RESPONSE_LIMIT);
      for (const secret of secrets)
        text = text.split(secret).join("<redacted>");
      JSON.parse(text);
      return new Response(text, {
        status: 200,
        headers: {
          "Content-Type": "application/json",
          "Cache-Control": "no-store",
        },
      });
    } catch {
      return reply(503, "RPC upstream unavailable");
    }
  }
  return reply(503, "RPC upstream unavailable");
}

const SHARED_LIMIT_SCRIPT = `
local n = redis.call("INCRBY", KEYS[1], ARGV[1])
if n == tonumber(ARGV[1]) then redis.call("EXPIRE", KEYS[1], 10) end
return n
`;

/** A shared per-client limit in Upstash Redis (issue #133): at most
 * RPC_WINDOW_LIMIT requests per client per 10 s window, across instances.
 * Fails open (null) on errors or after 300 ms, so a Redis outage never takes
 * the RPC proxy down; the per-instance limit still applies then. */
export function upstashRpcLimit(
  url: string,
  token: string,
  fetcher: typeof fetch = fetch,
  now: () => number = Date.now,
) {
  return async (peer: string, cost: number): Promise<boolean | null> => {
    const window = Math.floor(now() / 10_000);
    // Hash the address: the store holds no raw IPs.
    const digest = await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(peer),
    );
    const id = Array.from(new Uint8Array(digest).slice(0, 12), (b) =>
      b.toString(16).padStart(2, "0"),
    ).join("");
    try {
      const response = await fetcher(url, {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify([
          "EVAL",
          SHARED_LIMIT_SCRIPT,
          "1",
          `outcomia:rpc:${window}:${id}`,
          String(cost),
        ]),
        cache: "no-store",
        signal: AbortSignal.timeout(300),
      });
      if (!response.ok) return null;
      const { result } = (await response.json()) as { result?: unknown };
      const count = Number(result);
      return Number.isFinite(count) ? count <= RPC_WINDOW_LIMIT : null;
    } catch {
      return null;
    }
  };
}
