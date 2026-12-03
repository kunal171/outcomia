import { CANTON_ENABLED } from "../../../../lib/canton-enabled";
import { catalog, catalogCache } from "../../../../lib/canton/server";
export const runtime = "nodejs";
const read = catalogCache(() => catalog(process.env));
export async function GET() {
  if (!CANTON_ENABLED) return new Response("Not found", { status: 404 });
  try {
    const result = await read();
    return Response.json(result ?? { configured: false }, {
      headers: { "cache-control": "no-store" },
    });
  } catch {
    console.error("Canton public catalog read failed");
    return Response.json(
      { error: "Canton markets are temporarily unavailable." },
      { status: 503 },
    );
  }
}
