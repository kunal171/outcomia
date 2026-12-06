import {
  resolveHeliusDevnetUrl,
  serverRpcBackupUrl,
} from "../../../lib/rpc-config";
import { handleRpcProxy, upstashRpcLimit } from "../../../lib/rpc-proxy";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// One limit across every instance when the faucet's Upstash store is set.
// RPC_PROXY_SHARED_LIMIT=false turns it off (one Redis call per request).
const redisUrl = process.env.UPSTASH_REDIS_REST_URL?.trim().replace(/\/$/, "");
const redisToken = process.env.UPSTASH_REDIS_REST_TOKEN?.trim();
const sharedLimit =
  redisUrl && redisToken && process.env.RPC_PROXY_SHARED_LIMIT !== "false"
    ? upstashRpcLimit(redisUrl, redisToken)
    : undefined;

export async function POST(request: Request) {
  try {
    return await handleRpcProxy(request, {
      sharedLimit,
      endpoint:
        resolveHeliusDevnetUrl(
          process.env.HELIUS_RPC_URL,
          process.env.HELIUS_API_KEY,
        ) ?? "https://api.devnet.solana.com",
      backup: serverRpcBackupUrl(),
      programId:
        process.env.NEXT_PUBLIC_OUTCOMIA_PROGRAM_ID ??
        process.env.NEXT_PUBLIC_TIDEBOOK_PROGRAM_ID ??
        "AG4ztZvcZjzFKjoXLzH8M6U3if9CwVFTXH2FHjqg7SdL",
    });
  } catch {
    return Response.json(
      {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32000, message: "RPC not configured" },
      },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }
}
