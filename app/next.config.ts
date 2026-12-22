import type { NextConfig } from "next";
import { CANTON_ENABLED } from "./lib/canton-enabled";
import { indexerStreamRewrites } from "./lib/graphql/stream-rewrite";
import { securityHeaders } from "./lib/security-headers";

const nextConfig: NextConfig = {
  agentRules: false,
  // Dedicated verification builds can run beside an existing local dev server.
  distDir: process.env.OUTCOMIA_BUILD_DIR ?? ".next",
  experimental: {
    useTypeScriptCli: false,
  },
  reactStrictMode: true,
  // turbo-sdk lazily imports x402-fetch for paid uploads, which the app never
  // makes; see lib/x402-fetch-disabled.ts.
  turbopack: {
    resolveAlias: { "x402-fetch": "./lib/x402-fetch-disabled.ts" },
  },
  poweredByHeader: false,
  headers: async () => [
    { source: "/:path*", headers: securityHeaders(process.env) },
  ],
  rewrites: async () => ({
    beforeFiles: indexerStreamRewrites(process.env),
    afterFiles: [],
    fallback: [],
  }),
  redirects: async () =>
    CANTON_ENABLED
      ? []
      : [{ source: "/canton/:path*", destination: "/app", permanent: false }],
};

export default nextConfig;
