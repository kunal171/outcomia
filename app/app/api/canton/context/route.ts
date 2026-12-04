import { CANTON_ENABLED } from "../../../../lib/canton-enabled";
import { registryContext } from "../../../../lib/canton/server";
import {
  allowContextRequest,
  sessionParties,
} from "../../../../lib/canton/context-auth";
export const runtime = "nodejs";

const refuse = (status: number, error: string) =>
  Response.json({ error }, { status, headers: { "cache-control": "no-store" } });

export async function POST(request: Request) {
  if (!CANTON_ENABLED) return new Response("Not found", { status: 404 });
  if (request.headers.get("origin") !== new URL(request.url).origin)
    return refuse(403, "Invalid request origin.");
  try {
    const body = await request.text();
    if (body.length > 65536) return refuse(413, "Request too large.");
    const input = JSON.parse(body) as { party?: unknown };
    const party = typeof input?.party === "string" ? input.party : "";
    // The Origin header is easy to set outside a browser, so the caller must
    // also hold a session linked to the party it asks about (issue #127).
    const parties = await sessionParties(request, process.env);
    if (!parties) return refuse(401, "Sign in with your Canton party to trade.");
    if (!party || !parties.includes(party))
      return refuse(403, "This Canton party isn't linked to your session.");
    if (!(await allowContextRequest(party, process.env)))
      return Response.json(
        { error: "Too many requests. Try again in a minute." },
        { status: 429, headers: { "retry-after": "60", "cache-control": "no-store" } },
      );
    return Response.json(await registryContext(process.env, input), {
      headers: { "cache-control": "no-store" },
    });
  } catch {
    console.error("Canton registry context read failed");
    return refuse(503, "Registry transfer context is unavailable.");
  }
}
