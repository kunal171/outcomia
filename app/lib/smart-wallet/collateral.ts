import { BN, type Program } from "@anchor-lang/core";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { PublicKey, SystemProgram } from "@solana/web3.js";
import { type MobileMint } from "../collateral-display";
import { TOKEN_PROGRAM_ID } from "../outcomia";
import { assetCustody } from "../shared";
import { setupPayload, toBase64url } from "./proofs";
import { callWalletAuth } from "../auth/client";
import { sponsoredApproval, type ApprovalOptions } from "./approval";

export type TradingCollateral = {
  mint: MobileMint;
  initialized: boolean;
  nonce: string;
  freeAtoms: string;
  lockedAtoms: string;
  walletAtoms: string;
  hybrid: boolean;
  sponsorEnabled: boolean;
  pending: boolean;
};

const path = "smart-wallet/collateral";

export async function readTradingCollateral(mint: MobileMint, signal?: AbortSignal) {
  const result = await callWalletAuth<TradingCollateral>(path + "?mint=" + mint, undefined, signal, 8_000);
  if (result.mint !== mint) throw new Error("Couldn’t verify the trading balance mint");
  return result;
}

export function collateralInstruction(program: Program, owner: PublicKey, asset: MobileMint, amount?: BN) {
  const mint = new PublicKey(asset);
  const accounts = { ...assetCustody(owner, mint), tokenProgram: TOKEN_PROGRAM_ID };
  if (!amount) return program.methods.initializeAssetBalance()
    .accountsStrict({ ...accounts, systemProgram: SystemProgram.programId })
    .instruction();
  return program.methods.depositAsset(amount)
    .accountsStrict({ ...accounts, walletToken: getAssociatedTokenAddressSync(mint, owner, true) })
    .instruction();
}

/** Rebuild the exact setup or deposit locally before requesting a passkey. */
export async function moveTradingCollateral(program: Program, owner: PublicKey, mint: MobileMint, amount?: BN) {
  const request = { mint, amountAtoms: amount?.toString(10) };
  const instruction = await collateralInstruction(program, owner, mint, amount);
  const options = await callWalletAuth<ApprovalOptions & { nonce: string }>(path + "/options", request);
  if (options.payload !== toBase64url(await setupPayload(instruction)))
    throw new Error("The passkey approval does not match this balance update.");
  const proof = await sponsoredApproval(options, 3, BigInt(options.nonce));
  await callWalletAuth<{ pending: boolean }>(path, { ...request, proof }, undefined, 12_000);
  return options.nonce;
}
