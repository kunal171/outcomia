import { PublicKey } from "@solana/web3.js";
import { callWalletAuth } from "../auth/client";
import { fromBase64url, requestWalletApproval, toBase64url } from "./proofs";

export type WalletStatus =
  | { status: "no_passkey" | "unsupported_passkey" | "not_enrolled" | "enrollment_available" | "pending" }
  | { status: "ready"; authority: string; falconEnabled: boolean };

type EnrollmentOptions = {
  program: string;
  wallet: string;
  credentialId: string;
  compressedKey: string;
  payload: string;
  expiresAt: number;
};

/** Requests an on-chain enrollment proof, then sends only the signed assertion. */
export async function enrollMobileWallet() {
  const options = await callWalletAuth<EnrollmentOptions>("smart-wallet/enroll/options", {});
  const proof = await requestWalletApproval(options.credentialId, fromBase64url(options.compressedKey), {
    program: new PublicKey(options.program),
    wallet: new PublicKey(options.wallet),
    nonce: BigInt(0),
    expiresAt: BigInt(options.expiresAt),
    action: 0,
    payload: fromBase64url(options.payload),
  });
  return callWalletAuth<WalletStatus>("smart-wallet/enroll", {
    expiresAt: options.expiresAt,
    clientDataJson: toBase64url(proof.approval.clientDataJson),
    authenticatorData: toBase64url(proof.approval.authenticatorData),
    signature: toBase64url(proof.signature),
  }, undefined, 12_000);
}
