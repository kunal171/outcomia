import { isMobileMint } from "../collateral-display";
import type { Program } from "@anchor-lang/core";
import { PublicKey } from "@solana/web3.js";
import { callWalletAuth } from "../auth/client";
import { publicBinaryClaimInstruction, type Claim } from "../claims";
import { sponsoredApproval, type ApprovalOptions } from "./approval";
import { setupPayload, toBase64url } from "./proofs";
import type { MobileTrading } from "./trading";

/** Compare the indexer's challenge to the market and exact counts shown in the app. */
export async function redeemMobileBinaryPosition(
  program: Program,
  wallet: Pick<MobileTrading, "wallet" | "program" | "authority">,
  claim: Pick<Claim, "market" | "mint" | "vault" | "yes" | "no">,
) {
  const mint = claim.mint.toBase58();
  if (!isMobileMint(mint)) throw new Error("Unsupported collateral mint");
  const request = {
    mint,
    market: claim.market.toBase58(),
    yes: claim.yes.toString(10),
    no: claim.no.toString(10),
  };
  const ix = await publicBinaryClaimInstruction(
    program,
    new PublicKey(wallet.authority),
    claim,
  );
  const path = "smart-wallet/redeem";
  const options = await callWalletAuth<ApprovalOptions & { nonce: string }>(
    path + "/options",
    request,
    undefined,
    8_000,
  );
  if (
    options.program !== wallet.program ||
    options.wallet !== wallet.wallet ||
    options.payload !== toBase64url(await setupPayload(ix))
  ) {
    throw new Error("The passkey approval does not match this claim.");
  }
  const proof = await sponsoredApproval(options, 3, BigInt(options.nonce));
  return callWalletAuth<{ signature: string }>(
    path,
    { ...request, proof },
    undefined,
    12_000,
  );
}
