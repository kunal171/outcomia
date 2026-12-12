import { BN, type Program } from "@anchor-lang/core";
import {
  PublicKey,
  Transaction,
  type TransactionInstruction,
} from "@solana/web3.js";
import {
  deriveClubPredictionMarketPda,
  derivePredictionPositionPda,
  type PredictionMarketAccount,
  type PredictionPositionAccount,
} from "./prediction";

import { deriveVaultAuthorityPda, TOKEN_PROGRAM_ID } from "./outcomia";
import { assetAuthorityPda, assetBalancePda, assetVaultPda } from "./shared";

/** What a final binary market pays for a position's free contracts, in
 * collateral base units: YES pays yes × payout, NO pays no × payout, Invalid
 * pays half of the payout for each. Contracts locked in orders don't count. */
export function redeemablePayout(
  market: PredictionMarketAccount,
  position: PredictionPositionAccount,
): BN {
  const outcome = "resolved" in market.status ? market.finalOutcome : null;
  if (!outcome) return new BN(0);
  if ("yes" in outcome) return position.yesFree.mul(market.payoutPerContract);
  if ("no" in outcome) return position.noFree.mul(market.payoutPerContract);
  return position.yesFree
    .add(position.noFree)
    .mul(market.payoutPerContract.divn(2));
}

export interface ClaimSource {
  balance: PredictionPositionAccount;
  market: PredictionMarketAccount | null;
  metadata: { displayName: string; quoteSymbol: string } | null;
}

export interface Claim {
  market: PublicKey;
  mint: PublicKey;
  vault: PublicKey;
  /** Club markets redeem through their own instruction. */
  club: boolean;
  yes: BN;
  no: BN;
  payout: BN;
  name: string | null;
  symbol: string;
  decimals: number;
  /** Some contracts sit in open orders and are not part of this claim. */
  locked: boolean;
}

export function publicBinaryClaimInstruction(
  program: Program,
  owner: PublicKey,
  claim: Pick<Claim, "market" | "mint" | "vault" | "yes" | "no">,
) {
  return program.methods.redeemPrediction(claim.yes, claim.no)
    .accountsStrict({
      owner,
      market: claim.market,
      position: derivePredictionPositionPda(claim.market, owner),
      mint: claim.mint,
      assetBalance: assetBalancePda(owner, claim.mint),
      assetAuthority: assetAuthorityPda(claim.mint),
      assetVault: assetVaultPda(claim.mint),
      marketAuthority: deriveVaultAuthorityPda(claim.market),
      marketVault: claim.vault,
      tokenProgram: TOKEN_PROGRAM_ID,
    })
    .instruction();
}

/** Positions in final markets that pay something now. Redeeming takes every
 * free contract, so losing ones are cleared in the same instruction. */
export function claimsFrom(holdings: readonly ClaimSource[]): Claim[] {
  const claims: Claim[] = [];
  for (const { balance, market, metadata } of holdings) {
    if (!market) continue;
    const payout = redeemablePayout(market, balance);
    if (payout.isZero()) continue;
    claims.push({
      market: balance.market,
      mint: market.collateralMint,
      vault: market.collateralVault,
      club: deriveClubPredictionMarketPda(
        new Uint8Array(market.marketId),
      ).equals(balance.market),
      yes: balance.yesFree,
      no: balance.noFree,
      payout,
      name: metadata?.displayName || null,
      symbol: metadata?.quoteSymbol || "Collateral",
      decimals: market.payoutPerContract.toString().length - 1,
      locked: !balance.yesLocked.isZero() || !balance.noLocked.isZero(),
    });
  }
  return claims;
}

/** The largest serialized transaction Solana accepts. */
export const TRANSACTION_BYTES = 1232;

/** Serialized size of a legacy transaction holding these instructions. */
export function transactionBytes(
  instructions: TransactionInstruction[],
  payer: PublicKey,
): number {
  const tx = new Transaction();
  tx.feePayer = payer;
  tx.recentBlockhash = PublicKey.default.toBase58();
  tx.add(...instructions);
  const message = tx.compileMessage();
  // One byte for the signature count (under 128), then 64 bytes each.
  return (
    1 + 64 * message.header.numRequiredSignatures + message.serialize().length
  );
}

/** Packs instruction groups, in order, into as few transactions as fit. A
 * group (one claim, with any setup it needs) is never split. */
export function packInstructions(
  groups: TransactionInstruction[][],
  payer: PublicKey,
  limit = TRANSACTION_BYTES,
): TransactionInstruction[][] {
  const batches: TransactionInstruction[][] = [];
  for (const group of groups) {
    if (transactionBytes(group, payer) > limit)
      throw new Error("A claim does not fit in one transaction");
    const last = batches.at(-1);
    if (last && transactionBytes([...last, ...group], payer) <= limit)
      last.push(...group);
    else batches.push([...group]);
  }
  return batches;
}
