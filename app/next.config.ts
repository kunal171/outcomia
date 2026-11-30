import type { NextConfig } from "next";
import { CANTON_ENABLED } from "./lib/canton-enabled";

const nextConfig: NextConfig = {
  agentRules: false,
  // Dedicated verification builds can run beside an existing local dev server.
  distDir: process.env.OUTCOMIA_BUILD_DIR ?? ".next",
  experimental: {
    useTypeScriptCli: false,
  },
  reactStrictMode: true,
  redirects: async () =>
    CANTON_ENABLED
      ? []
      : [{ source: "/canton/:path*", destination: "/app", permanent: false }],
};

export default nextConfig;
