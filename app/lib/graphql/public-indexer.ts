import { PublicKey } from "@solana/web3.js";
import { CANTON_ENABLED } from "../canton-enabled";
import type { PlatformStats } from "../platform-stats";
import { publicRequestOrigin } from "../request-origin";
import { clientIdentityHeaders } from "./proxy";
import type { PublicProfileView } from "./public-reads";
import {
  PUBLIC_PROFILE_QUERY,
  PUBLIC_TRADER_SUMMARY_QUERY,
  type Profile,
  type ProfileLookup,
  type TraderStats,
} from "./social";
import { PLATFORM_STATS_QUERY } from "./stats";

/** Canonical lookup and Redis key for an existing public profile route. */
export function parsePublicProfileId(raw: string) {
  const id = raw.trim();
  if (/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(id)) {
    try {
      const wallet = new PublicKey(id).toBase58();
      return { key: `wallet:${wallet}`, lookup: { wallet } };
    } catch {
      return null;
    }
  }
  if (CANTON_ENABLED && id.length <= 255 && /^[A-Za-z0-9_:-]+::[0-9a-fA-F]{8,}$/.test(id)) {
    return { key: `party:${id}`, lookup: { party: id } };
  }
  if (/^[a-z0-9_]{3,20}$/i.test(id)) {
    const username = id.toLowerCase();
    return { key: `username:${username}`, lookup: { username } };
  }
  return null;
}

/** Fixed public operations only. Never forward the browser's session cookie. */
async function readIndexer<T>(
  request: Request,
  query: string,
  variables: Record<string, unknown> = {},
): Promise<T> {
  const endpoint = process.env.INDEXER_API_URL;
  const origin = publicRequestOrigin(request);
  if (!endpoint || !origin) throw new Error("Indexed data service is not configured");
  const url = new URL("graphql", `${endpoint.replace(/\/$/, "")}/`);
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
    throw new Error("Invalid indexer endpoint");
  }
  const response = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: origin,
      ...clientIdentityHeaders(request, process.env.INDEXER_PROXY_SECRET),
    },
    body: JSON.stringify({ query, variables }),
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(6_500),
  });
  if (!response.ok) throw new Error("Indexed data service is unavailable");
  const result = await response.json() as { data?: T; errors?: unknown[] };
  if (!result.data || result.errors?.length) throw new Error("Public indexer read failed");
  return result.data;
}

export async function readPlatformStats(request: Request): Promise<PlatformStats> {
  const { platformStats } = await readIndexer<{ platformStats: PlatformStats }>(
    request, PLATFORM_STATS_QUERY,
  );
  if (!platformStats || !Array.isArray(platformStats.volume) || !Array.isArray(platformStats.daily)) {
    throw new Error("Platform stats missing");
  }
  return platformStats;
}

export async function readPublicProfile(
  request: Request,
  lookup: ProfileLookup,
): Promise<PublicProfileView | null> {
  let wallet = lookup.wallet;
  if (!wallet) {
    const { profile } = await readIndexer<{ profile: Profile | null }>(
      request, PUBLIC_PROFILE_QUERY, lookup,
    );
    if (profile === null) return null;
    if (!profile) throw new Error("Public profile result missing");
    if (!profile.wallet) return { stats: { wallet: null, profile, perMint: [] }, mints: [] };
    wallet = profile.wallet;
  }
  // Fetch the visible stats and mint symbols together. Detailed trades,
  // positions and memberships are not needed by the public profile.
  const data = await readIndexer<{
    traderStats: Pick<TraderStats, "wallet" | "profile" | "perMint">;
    leaderboardMints: PublicProfileView["mints"];
  }>(request, PUBLIC_TRADER_SUMMARY_QUERY, { wallet });
  if (data.traderStats?.wallet !== wallet || !Array.isArray(data.traderStats.perMint)
    || !Array.isArray(data.leaderboardMints)) throw new Error("Trader summary missing");
  return { stats: data.traderStats, mints: data.leaderboardMints };
}
