import { callWalletAuth } from "../auth/client";
import { sponsoredApproval, type ApprovalOptions } from "./approval";

export type WalletStatus =
  | { status: "no_passkey" | "unsupported_passkey" | "not_enrolled" | "enrollment_available" | "pending" }
  | { status: "ready"; authority: string; falconEnabled: boolean };

/** Requests an on-chain enrollment proof, then sends only the signed assertion. */
export async function enrollMobileWallet() {
  const options = await callWalletAuth<ApprovalOptions>("smart-wallet/enroll/options", {});
  const proof = await sponsoredApproval(options, 0, BigInt(0));
  return callWalletAuth<WalletStatus>("smart-wallet/enroll", proof, undefined, 12_000);
}
