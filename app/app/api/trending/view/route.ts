import { recordView } from "../../../../lib/trending-server";
import { isAddress } from "../../../../lib/trending";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Counts a market page view toward Trending. Same-origin only. */
export async function POST(request: Request) {
  const host = request.headers.get("host");
  let sameOrigin = false;
  try {
    sameOrigin = new URL(request.headers.get("origin") ?? "").host === host;
  } catch {
    sameOrigin = false;
  }
  if (!host || !sameOrigin) return new Response(null, { status: 403 });
  if (Number(request.headers.get("content-length") ?? 0) > 200)
    return new Response(null, { status: 413 });
  const body = await request.text();
  if (body.length > 200) return new Response(null, { status: 413 });
  let market: unknown;
  try {
    market = (JSON.parse(body) as { market?: unknown } | null)?.market;
  } catch {
    return new Response(null, { status: 400 });
  }
  if (!isAddress(market)) return new Response(null, { status: 400 });
  await recordView(request, market);
  return new Response(null, { status: 204 });
}
