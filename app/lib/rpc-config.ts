import type { ConnectionConfig } from "@solana/web3.js";
import { mayFallBack } from "./rpc-proxy";

/** Resolve a browser Helius endpoint without logging its key. */
export function resolveHeliusDevnetUrl(
  configuredUrl?: string,
  configuredKey?: string,
): string | null {
  const raw = configuredUrl?.trim();
  const key = configuredKey?.trim();
  if (!raw && !key) return null;
  let url: URL;
  try {
    url = new URL(raw || "https://devnet.helius-rpc.com");
  } catch {
    throw new Error(
      "NEXT_PUBLIC_HELIUS_RPC_URL must be a valid Helius devnet URL",
    );
  }
  if (url.protocol !== "https:" || url.hostname !== "devnet.helius-rpc.com")
    throw new Error("Use the HTTPS Helius devnet endpoint for this devnet app");
  if (key) url.searchParams.set("api-key", key);
  // A base URL without a key is only a placeholder, not a usable primary.
  if (!url.searchParams.get("api-key")) return null;
  return url.toString();
}

/** The RPC endpoint for server-side reads: Helius when configured, else the
 * configured HTTPS endpoint, else public devnet. Never sent to the browser. */
export function serverRpcUrl(): string {
  let helius: string | null = null;
  try {
    helius = resolveHeliusDevnetUrl(
      process.env.HELIUS_RPC_URL,
      process.env.HELIUS_API_KEY,
    );
  } catch {
    helius = null;
  }
  const configured = process.env.NEXT_PUBLIC_SOLANA_RPC_URL?.trim();
  return (
    helius ??
    (configured?.startsWith("https://")
      ? configured
      : "https://api.devnet.solana.com")
  );
}

/** The backup RPC endpoint for the server: Helius devnet with
 * HELIUS_BACKUP_API_KEY, or null when it is not set. Never sent to the
 * browser. */
export function serverRpcBackupUrl(): string | null {
  try {
    return resolveHeliusDevnetUrl(undefined, process.env.HELIUS_BACKUP_API_KEY);
  } catch {
    return null;
  }
}

/** A fetch for web3.js that sends a failed request to `backup` instead, when
 * mayFallBack allows it (reads after any failure; signed transactions only
 * after an outright refusal). Undefined when there is no backup. */
export function fallbackFetch(backup: string | null): typeof fetch | undefined {
  if (!backup) return undefined;
  return async (input, init) => {
    const broadcast =
      typeof init?.body === "string" && init.body.includes('"sendTransaction"');
    try {
      const response = await fetch(input, init);
      if (response.ok || !mayFallBack(response.status, broadcast))
        return response;
    } catch (error) {
      if (!mayFallBack(null, broadcast)) throw error;
    }
    return fetch(backup, init);
  };
}

/** Connection settings for server-side RPC: confirmed commitment, with the
 * backup endpoint (if set) taking over failed requests. */
export function serverConnectionConfig(): ConnectionConfig {
  const fetchWithBackup = fallbackFetch(serverRpcBackupUrl());
  return fetchWithBackup
    ? { commitment: "confirmed", fetch: fetchWithBackup }
    : { commitment: "confirmed" };
}
