import { PublicKey } from "@solana/web3.js";
import { fromBase64url, requestWalletApproval, toBase64url, type Action } from "./proofs";

export type ApprovalOptions = {
  program: string;
  wallet: string;
  credentialId: string;
  compressedKey: string;
  payload: string;
  expiresAt: number;
};

/** Encodes an approval for the indexer without sending a client-built transaction. */
export async function sponsoredApproval(options: ApprovalOptions, action: Action["action"], nonce: bigint) {
  const proof = await requestWalletApproval(options.credentialId, fromBase64url(options.compressedKey), {
    program: new PublicKey(options.program),
    wallet: new PublicKey(options.wallet),
    nonce,
    expiresAt: BigInt(options.expiresAt),
    action,
    payload: fromBase64url(options.payload),
  });
  return {
    expiresAt: options.expiresAt,
    clientDataJson: toBase64url(proof.approval.clientDataJson),
    authenticatorData: toBase64url(proof.approval.authenticatorData),
    signature: toBase64url(proof.signature),
  };
}
