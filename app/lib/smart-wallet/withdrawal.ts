import { Buffer } from "buffer";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { PublicKey } from "@solana/web3.js";
import { callWalletAuth } from "../auth/client";
import type { MobileMint } from "../collateral-display";
import { sponsoredApproval, type ApprovalOptions } from "./approval";
import { toBase64url, withdrawalPayload } from "./proofs";

export type WithdrawalSource = "wallet" | "trading";
export type WithdrawalRequest = {
  mint: MobileMint;
  amountAtoms: string;
  recipient: string;
  source: WithdrawalSource;
};

const path = "smart-wallet/withdraw";

export function withdrawalRecipient(value: string) {
  try {
    const recipient = new PublicKey(value.trim());
    if (
      !recipient.equals(PublicKey.default) &&
      PublicKey.isOnCurve(recipient.toBytes())
    ) {
      return recipient;
    }
  } catch {
    // Both parse errors and unsupported owners give the same form error.
  }
  throw new Error("Enter a valid Solana wallet address.");
}

/** Check the approved recipient, amount, source and mobile wallet before WebAuthn. */
export async function withdrawMobileCollateral(
  authority: PublicKey,
  request: WithdrawalRequest,
) {
  const options = await callWalletAuth<ApprovalOptions & { nonce: string }>(
    path + "/options",
    request,
    undefined,
    8_000,
  );
  const program = new PublicKey(options.program);
  const config = new PublicKey(options.wallet);
  const [walletAuthority] = PublicKey.findProgramAddressSync(
    [Buffer.from("authority"), config.toBuffer()],
    program,
  );
  const recipient = withdrawalRecipient(request.recipient);
  const mint = new PublicKey(request.mint);
  const destination = getAssociatedTokenAddressSync(mint, recipient);
  const payload = await withdrawalPayload(
    mint,
    destination,
    recipient,
    BigInt(request.amountAtoms),
  );
  if (
    !walletAuthority.equals(authority) ||
    toBase64url(payload) !== options.payload
  ) {
    throw new Error("The passkey approval does not match this withdrawal.");
  }
  const action = request.source === "trading" ? 4 : 7;
  const proof = await sponsoredApproval(options, action, BigInt(options.nonce));
  return callWalletAuth<{ signature: string }>(
    path,
    { ...request, proof },
    undefined,
    12_000,
  );
}
