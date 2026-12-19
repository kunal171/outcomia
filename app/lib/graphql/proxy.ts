import { isMobileMint } from "../collateral-display";
import { publicRequestOrigin } from "../request-origin";

/** Same-origin boundary keeps HttpOnly sessions out of browser JavaScript. */
const smartWalletsEnabled = process.env.NEXT_PUBLIC_PASSKEYS_ENABLED === "true" &&
  process.env.NEXT_PUBLIC_SMART_WALLETS_ENABLED === "true";

const reads = new Set([
  "auth/me",
  ...(smartWalletsEnabled ? ["auth/smart-wallet", "auth/smart-wallet/collateral", "auth/smart-wallet/trading"] : []),
]);

const paths = new Set([
  "graphql",
  "gameday/teams",
  "graphql/stream",
  "auth/challenge",
  "auth/verify",
  "auth/logout",
  "auth/logout-all",
  "auth/solana/link",
  ...(smartWalletsEnabled ? [
    "auth/smart-wallet/enroll", "auth/smart-wallet/enroll/options",
    "auth/smart-wallet/collateral", "auth/smart-wallet/collateral/options",
    "auth/smart-wallet/redeem", "auth/smart-wallet/redeem/options",
    "auth/smart-wallet/withdraw", "auth/smart-wallet/withdraw/options",
    "auth/smart-wallet/trading", "auth/smart-wallet/trading/options",
    "auth/smart-wallet/trading/order", "auth/smart-wallet/trading/order/quote",
  ] : []),
  ...(process.env.NEXT_PUBLIC_PASSKEYS_ENABLED === "true"
    ? [
        "auth/passkey/register/options",
        "auth/passkey/register",
        "auth/passkey/sign-in/options",
        "auth/passkey/sign-in",
      ]
    : []),
  // See lib/canton-enabled.ts.
  ...(process.env.NEXT_PUBLIC_CANTON_ENABLED === "true"
    ? ["auth/canton/challenge", "auth/canton/verify", "auth/canton/unlink"]
    : []),
]);
/** Rate-limit identity for the indexer's sign-in limits.
 * Vercel sets x-real-ip / x-forwarded-for from the connection, replacing any
 * client-supplied values. The indexer trusts the forwarded IP only together
 * with the shared server-only secret, so callers cannot forge it directly.
 * Returns no headers unless both a secret and a client IP are available. */
export function clientIdentityHeaders(
  request: Request,
  secret: string | undefined,
): Record<string, string> {
  const client =
    request.headers.get("x-real-ip")?.trim() ||
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  if (!secret || !client) return {};
  return {
    "x-outcomia-client-ip": client,
    "x-outcomia-proxy-token": secret,
  };
}
export async function proxyIndexerRequest(
  request: Request,
  context: { params: Promise<{ path: string[] }> },
) {
  const path = (await context.params).path.join("/");
  if (!(request.method === "GET" ? reads : paths).has(path))
    return new Response("Not found", { status: 404 });
  const origin = publicRequestOrigin(request);
  if (!origin || (request.method === "POST" && request.headers.get("origin") !== origin))
    return Response.json({ error: "Request origin mismatch" }, { status: 403 });
  const finish = (response: Response) => {
    if (path === "auth/logout" || path === "auth/logout-all")
      for (const name of ["outcomia_session", "outcomia_challenge", "outcomia_passkey_challenge"])
        response.headers.append(
          "Set-Cookie",
          `${name}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${origin.startsWith("https:") ? "; Secure" : ""}`,
        );
    return response;
  };
  const endpoint = process.env.INDEXER_API_URL;
  if (!endpoint)
    return finish(
      Response.json(
        { error: "Indexed data service is not configured" },
        { status: 503 },
      ),
    );
  try {
    const base = new URL(endpoint);
    if (
      !["http:", "https:"].includes(base.protocol) ||
      base.username ||
      base.password
    )
      throw new Error("Invalid indexer endpoint");
    const body = request.method === "POST" ? await request.text() : undefined;
    if (body && new TextEncoder().encode(body).length > 32768)
      return new Response("Request too large", { status: 413 });
    const headers = new Headers({
      "Content-Type": "application/json",
      Origin: origin,
      ...clientIdentityHeaders(request, process.env.INDEXER_PROXY_SECRET),
    });
    const cookie = request.headers.get("cookie");
    if (cookie) headers.set("cookie", cookie);
    const streaming = path === "graphql/stream";
    const upstream = new URL(path, `${base.href.replace(/\/$/, "")}/`);
    if (request.method === "GET" && path === "auth/smart-wallet/collateral") {
      const mints = new URL(request.url).searchParams.getAll("mint");
      if (mints.length > 1 || (mints.length && !isMobileMint(mints[0])))
        return new Response("Invalid collateral mint", { status: 400 });
      if (mints.length) upstream.searchParams.set("mint", mints[0]);
    }
    const response = await fetch(
      upstream,
      {
        method: request.method,
        headers,
        body,
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.any([
          request.signal,
          AbortSignal.timeout(streaming ? 240000 : 15000),
        ]),
      },
    );
    const output = new Headers({
      "Cache-Control": "no-store",
      "Content-Type":
        response.headers.get("content-type") ?? "application/json",
    });
    for (const value of response.headers.getSetCookie())
      output.append("set-cookie", value);
    if (streaming) output.set("X-Accel-Buffering", "no");
    return finish(
      new Response(response.body, { status: response.status, headers: output }),
    );
  } catch {
    return finish(
      Response.json(
        { error: "Indexed data service is unavailable" },
        { status: 503, headers: { "Cache-Control": "no-store" } },
      ),
    );
  }
}
