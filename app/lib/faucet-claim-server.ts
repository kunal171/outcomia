/** Server-side check of a signed faucet claim (see lib/faucet-claim.ts). */
import { createPublicKey, verify } from "node:crypto";
import { PublicKey } from "@solana/web3.js";
import {
  CLAIM_MAX_AGE_MS,
  faucetAsset,
  faucetClaimMessage,
  type FaucetAsset,
} from "./faucet-claim";

export type VerifiedClaim = { wallet: PublicKey; asset: FaucetAsset };

/** Returns the claim when `body` is signed by its wallet, for this `host`,
 * within CLAIM_MAX_AGE_MS of `now`; otherwise a reason to refuse it. */
export function verifyFaucetClaim(
  body: unknown,
  host: string,
  now: number,
): VerifiedClaim | { error: string } {
  const b = (body ?? {}) as Record<string, unknown>;
  let wallet: PublicKey;
  try {
    if (typeof b.wallet !== "string") throw new Error();
    wallet = new PublicKey(b.wallet);
  } catch {
    return { error: "A valid wallet address is required" };
  }
  const issuedAt = b.issuedAt;
  if (
    typeof issuedAt !== "number" ||
    !Number.isSafeInteger(issuedAt) ||
    Math.abs(now - issuedAt) > CLAIM_MAX_AGE_MS
  )
    return { error: "The claim has expired. Please try again." };
  if (typeof b.signature !== "string" || b.signature.length > 200)
    return { error: "Sign the claim with your wallet" };
  const signature = Buffer.from(b.signature, "base64");
  if (signature.length !== 64)
    return { error: "Sign the claim with your wallet" };
  const asset = faucetAsset(b.asset);
  const message = faucetClaimMessage({
    wallet: wallet.toBase58(),
    asset,
    host,
    issuedAt,
  });
  const key = createPublicKey({
    key: {
      kty: "OKP",
      crv: "Ed25519",
      x: Buffer.from(wallet.toBytes()).toString("base64url"),
    },
    format: "jwk",
  });
  let valid = false;
  try {
    valid = verify(null, Buffer.from(message), key, signature);
  } catch {
    valid = false;
  }
  return valid ? { wallet, asset } : { error: "The claim signature is not valid" };
}
