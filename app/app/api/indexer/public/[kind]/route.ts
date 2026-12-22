import { after } from "next/server";
import {
  parsePublicProfileId,
  readPlatformStats,
  readPublicProfile,
} from "../../../../../lib/graphql/public-indexer";
import type { PublicProfileView, Snapshot } from "../../../../../lib/graphql/public-reads";
import { loadPublicSnapshot } from "../../../../../lib/graphql/public-snapshot-cache";

const STATS_FRESH = 60;
const PROFILE_FRESH = 30;
const noStore = { "Cache-Control": "no-store" };

function reply<T>(snapshot: Snapshot<T>, freshSeconds: number, cacheable = true) {
  const remaining = Math.floor((snapshot.updatedAt + freshSeconds * 1000 - Date.now()) / 1000);
  const headers = !cacheable || snapshot.stale || remaining < 1 ? noStore : {
    "Cache-Control": "public, max-age=0, must-revalidate",
    "Vercel-CDN-Cache-Control": `public, s-maxage=${remaining}`,
  };
  return Response.json(snapshot, { headers });
}

function cacheableProfile(data: PublicProfileView | null) {
  return !!(data?.stats.profile || data?.stats.perMint.length);
}

/** No request can supply its own GraphQL document or choose private fields. */
export async function GET(request: Request, context: { params: Promise<{ kind: string }> }) {
  const { kind } = await context.params;
  const params = new URL(request.url).searchParams;
  try {
    if (kind === "stats" && params.size === 0) {
      const snapshot = await loadPublicSnapshot(
        "stats",
        { freshSeconds: STATS_FRESH, keepSeconds: 86_400, cacheable: () => true },
        () => readPlatformStats(request),
        after,
      );
      return reply(snapshot, STATS_FRESH);
    }
    if (kind === "profile" && params.size === 1 && params.has("id")) {
      const target = parsePublicProfileId(params.get("id") ?? "");
      if (!target) return reply({ data: null, updatedAt: Date.now(), stale: false }, PROFILE_FRESH, false);
      const snapshot = await loadPublicSnapshot(
        `profile:${target.key}`,
        { freshSeconds: PROFILE_FRESH, keepSeconds: 900, cacheable: cacheableProfile },
        () => readPublicProfile(request, target.lookup),
        after,
      );
      return reply(snapshot, PROFILE_FRESH, cacheableProfile(snapshot.data));
    }
    return Response.json({ error: "Unknown public query" }, { status: 400, headers: noStore });
  } catch {
    return Response.json({ error: "Indexed data service is unavailable" }, { status: 503, headers: noStore });
  }
}
