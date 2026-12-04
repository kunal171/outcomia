/** Faucet claims must be signed by the wallet that receives the tokens
 * (issue #133), so nobody can spend another wallet's claim. The client signs
 * this message with the wallet's signMessage; the server rebuilds it from
 * the request and verifies the Ed25519 signature. */

/** Which faucet a claim is for. */
export type FaucetAsset = "test-usdc" | "test-pair";
export const faucetAsset = (value: unknown): FaucetAsset =>
  value === "test-usdc" ? "test-usdc" : "test-pair";

/** How far a claim's time may be from the server's, either way. */
export const CLAIM_MAX_AGE_MS = 5 * 60_000;

/** The exact text a wallet signs to claim. `host` is the site's host, so a
 * signature made for another site can't be replayed here. */
export function faucetClaimMessage(claim: {
  wallet: string;
  asset: FaucetAsset;
  host: string;
  issuedAt: number;
}) {
  return [
    "Outcomia test token faucet",
    "",
    "Sign to claim free devnet test tokens. This costs nothing and does not",
    "approve any transaction.",
    "",
    `Wallet: ${claim.wallet}`,
    `Tokens: ${claim.asset}`,
    `Site: ${claim.host}`,
    `Issued: ${new Date(claim.issuedAt).toISOString()}`,
  ].join("\n");
}

const toBase64 = (bytes: Uint8Array) => {
  let text = "";
  for (const b of bytes) text += String.fromCharCode(b);
  return btoa(text);
};

/** Signs and sends a claim from the browser. Returns the parsed reply. */
export async function sendFaucetClaim(
  wallet: string,
  asset: FaucetAsset,
  signMessage: ((message: Uint8Array) => Promise<Uint8Array>) | undefined,
) {
  if (!signMessage)
    throw new Error(
      "This wallet can't sign messages, so it can't claim test tokens.",
    );
  const issuedAt = Date.now();
  const message = faucetClaimMessage({
    wallet,
    asset,
    host: window.location.host,
    issuedAt,
  });
  const signature = await signMessage(new TextEncoder().encode(message));
  const response = await fetch("/api/faucet", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      wallet,
      asset,
      issuedAt,
      signature: toBase64(signature),
    }),
  });
  const body = (await response.json().catch(() => ({}))) as {
    signature?: string;
    error?: string;
    retryAfter?: number;
  };
  return { response, body };
}
