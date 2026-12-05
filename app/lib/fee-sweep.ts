/** Sweeping earned trading fees to the protocol treasury. Fees stay with the
 * book that earned them until swept; a sweep moves the whole balance to the
 * treasury's token account, which is the only destination the program
 * accepts. Anyone may sweep, so it can ride along with finalizing a market. */
import type { Program } from "@anchor-lang/core";
import { PublicKey, type TransactionInstruction } from "@solana/web3.js";
import {
  createAssociatedTokenAccountIdempotentInstruction,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import { disputeConfigPda, readDisputeConfig } from "./disputes";
import { multiBookPda } from "./multi-outcome";
import { TOKEN_PROGRAM_ID } from "./outcomia";
import { assetAuthorityPda, assetVaultPda } from "./shared";

/** The protocol treasury (the dispute settings' treasury). */
export async function protocolTreasury(p: Program): Promise<PublicKey> {
  const config = await readDisputeConfig(p);
  if (!config) throw new Error("The protocol treasury isn't configured yet.");
  return config.treasury;
}

/** The treasury's token account for `mint`, created if missing (the payer
 * covers its rent once), followed by `sweep`. */
function withTreasuryAccount(
  payer: PublicKey,
  treasury: PublicKey,
  mint: PublicKey,
) {
  const destination = getAssociatedTokenAddressSync(mint, treasury, true);
  return {
    destination,
    create: createAssociatedTokenAccountIdempotentInstruction(
      payer,
      destination,
      treasury,
      mint,
    ),
  };
}

/** Sweeps a shared or club book (binary or spot) to the treasury. */
export async function sweepBookInstructions(
  p: Program,
  payer: PublicKey,
  book: PublicKey,
  mint: PublicKey,
  treasury?: PublicKey,
): Promise<TransactionInstruction[]> {
  const owner = treasury ?? (await protocolTreasury(p));
  const { destination, create } = withTreasuryAccount(payer, owner, mint);
  return [
    create,
    await p.methods
      .sweepBookFees()
      .accountsStrict({
        disputeConfig: disputeConfigPda(),
        book,
        mint,
        destination,
        vaultAuthority: assetAuthorityPda(mint),
        assetVault: assetVaultPda(mint),
        tokenProgram: TOKEN_PROGRAM_ID,
      })
      .instruction(),
  ];
}

/** Sweeps a multi-outcome book (public or club) to the treasury. */
export async function sweepMultiOutcomeInstructions(
  p: Program,
  payer: PublicKey,
  market: PublicKey,
  mint: PublicKey,
  treasury?: PublicKey,
): Promise<TransactionInstruction[]> {
  const owner = treasury ?? (await protocolTreasury(p));
  const { destination, create } = withTreasuryAccount(payer, owner, mint);
  return [
    create,
    await p.methods
      .sweepMultiOutcomeFees()
      .accountsStrict({
        disputeConfig: disputeConfigPda(),
        market,
        book: multiBookPda(market),
        mint,
        destination,
        vaultAuthority: assetAuthorityPda(mint),
        assetVault: assetVaultPda(mint),
        tokenProgram: TOKEN_PROGRAM_ID,
      })
      .instruction(),
  ];
}
