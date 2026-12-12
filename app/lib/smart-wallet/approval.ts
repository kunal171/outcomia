import { PublicKey, type Connection } from "@solana/web3.js";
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

/** Read finalized status so a following approval uses the consumed nonce. */
export async function waitForMobileApproval(
  connection: Connection,
  signature: string,
) {
  const deadline = Date.now() + 28_000;
  while (Date.now() < deadline) {
    const status = (await connection.getSignatureStatuses([signature]))
      .value[0];
    if (status?.err)
      throw new Error("Solana rejected the mobile wallet update");
    if (status?.confirmationStatus === "finalized") return;
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
  throw new Error(
    "Solana is still confirming your wallet update. Refresh before retrying.",
  );
}
