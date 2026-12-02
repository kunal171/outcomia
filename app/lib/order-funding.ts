/** Tops up a trader's free balance inside the order's own transaction, so a
 * first order (or one slightly over the balance) needs no separate deposit. */
import { BN, type Program } from "@anchor-lang/core";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import type { PublicKey, TransactionInstruction } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID } from "./outcomia";
import { assetBalancePda, assetCustody, sharedAccounts } from "./shared";

/** Most collateral a buy can lock, in atoms: its limit for every contract
 * (fills happen at the limit or better) plus the taker fee, rounded up.
 * Sells lock contracts you hold, never collateral, so they need no deposit. */
export function maxBuyCost(args: { price: BN; quantity: BN; feeBps: number }) {
  const notional = args.price.mul(args.quantity);
  return notional.add(notional.muln(args.feeBps).addn(9999).divn(10000));
}

/** The deposit that brings free balance up to `needed`, or how much the
 * wallet is missing. `balanceExists` is false when the order's own
 * transaction creates the balance first. */
export async function depositShortfall(
  program: Program,
  owner: PublicKey,
  mint: PublicKey,
  needed: BN,
) {
  const walletToken = getAssociatedTokenAddressSync(mint, owner);
  const [balance, token] = await Promise.all([
    sharedAccounts(program)
      .assetBalance.fetchNullable(assetBalancePda(owner, mint))
      .catch(() => null),
    program.provider.connection
      .getTokenAccountBalance(walletToken, "confirmed")
      .then((r) => new BN(r.value.amount))
      .catch(() => new BN(0)),
  ]);
  const free: BN = balance?.free ?? new BN(0);
  const deposit = needed.gt(free) ? needed.sub(free) : new BN(0);
  if (deposit.isZero())
    return { deposit, walletShort: new BN(0), instruction: null };
  if (deposit.gt(token))
    return { deposit, walletShort: deposit.sub(token), instruction: null };
  const instruction: TransactionInstruction = await program.methods
    .depositAsset(deposit)
    .accountsPartial({
      ...assetCustody(owner, mint),
      walletToken,
      tokenProgram: TOKEN_PROGRAM_ID,
    })
    .instruction();
  return { deposit, walletShort: new BN(0), instruction };
}

/** Program errors that mean "not enough free collateral". */
export const FUNDING_ERRORS = new Set([
  "InsufficientFreeBalance",
  "InsufficientCollateral",
]);
