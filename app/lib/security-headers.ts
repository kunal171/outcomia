/** Response headers for every page and API route (issue #124).
 *
 * Enforced now: no framing (clickjacking on wallet approval pages), no MIME
 * sniffing, a referrer policy and a minimal permissions policy.
 *
 * The full Content-Security-Policy starts as Report-Only: wallets, analytics
 * and Arweave uploads reach many origins, so violations are watched in the
 * browser console before the policy is enforced (docs/security-headers.md). */

/** Origins of the RPC endpoints this build talks to, http(s) and ws(s). */
export function rpcOrigins(env: Record<string, string | undefined>): string[] {
  const urls = [
    env.NEXT_PUBLIC_SOLANA_RPC_URL,
    env.NEXT_PUBLIC_SOLANA_WS_URL,
    ...(env.NEXT_PUBLIC_SOLANA_RPC_FALLBACK_URLS ?? "").split(","),
  ];
  const origins = new Set<string>();
  for (const raw of urls) {
    const text = raw?.trim();
    if (!text) continue;
    try {
      const url = new URL(text);
      if (!["http:", "https:", "ws:", "wss:"].includes(url.protocol)) continue;
      origins.add(url.origin);
      // Web3.js opens the matching websocket for an http endpoint.
      const ws = url.protocol === "https:" ? "wss:" : url.protocol === "http:" ? "ws:" : null;
      if (ws) origins.add(`${ws}//${url.host}`);
    } catch {
      // Unparseable values are left out rather than widening the policy.
    }
  }
  return [...origins].sort();
}

const CONNECT = [
  "'self'",
  "https://api.devnet.solana.com",
  "wss://api.devnet.solana.com",
  "https://hermes.pyth.network",
  // Arweave rules and evidence uploads (Turbo) and reads.
  "https://*.ardrive.io",
  "https://turbo-gateway.com",
  "https://arweave.net",
  "https://ar-io.dev",
  // Google Analytics 4.
  "https://www.googletagmanager.com",
  "https://*.google-analytics.com",
  "https://*.analytics.google.com",
  "https://www.google.com",
];

/** The Content-Security-Policy to watch in Report-Only mode. */
export function reportOnlyPolicy(env: Record<string, string | undefined>) {
  // In-app storage top-ups send SOL to Turbo through Solana mainnet.
  const topUp =
    env.NEXT_PUBLIC_STORAGE_TOP_UP_ENABLED === "true"
      ? ["https://api.mainnet-beta.solana.com"]
      : [];
  const connect = [...new Set([...CONNECT, ...rpcOrigins(env), ...topUp])];
  return [
    "default-src 'self'",
    // Next.js inlines its boot scripts; nonces are the next step.
    "script-src 'self' 'unsafe-inline' https://www.googletagmanager.com",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "img-src 'self' data: blob: https:",
    "font-src 'self' data: https://fonts.gstatic.com",
    `connect-src ${connect.join(" ")}`,
    "worker-src 'self' blob:",
    "frame-src 'self'",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "object-src 'none'",
  ].join("; ");
}

/** Every header, as Next.js `headers()` expects them. */
export function securityHeaders(env: Record<string, string | undefined>) {
  return [
    // Enforced. frame-ancestors is the modern form; X-Frame-Options covers
    // older browsers. Neither affects links, popups or wallet extensions.
    {
      key: "Content-Security-Policy",
      value: "frame-ancestors 'none'; base-uri 'self'; object-src 'none'",
    },
    { key: "X-Frame-Options", value: "DENY" },
    { key: "X-Content-Type-Options", value: "nosniff" },
    // Web Analytics reads document.referrer. Keep previous page paths out of
    // production analytics, including when both pages share an origin.
    {
      key: "Referrer-Policy",
      value: env.VERCEL_ENV === "production" ? "strict-origin" : "strict-origin-when-cross-origin",
    },
    {
      key: "Permissions-Policy",
      value: "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
    },
    { key: "Content-Security-Policy-Report-Only", value: reportOnlyPolicy(env) },
  ];
}
