/** Tops up a trader's free balance inside the order's own transaction, so a
 * first order (or one slightly over the balance) needs no separate deposit. */
import { BN, type Program } from "@anchor-lang/core";
import {
  AccountLayout,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import type {
  Connection,
  PublicKey,
  TransactionInstruction,
} from "@solana/web3.js";
import { TOKEN_PROGRAM_ID } from "./outcomia";
import { assetBalancePda, assetCustody, sharedAccounts } from "./shared";

/** Most collateral a buy can lock, in atoms: its limit for every contract
 * (fills happen at the limit or better) plus the taker fee, rounded up.
 * Sells lock contracts you hold, never collateral, so they need no deposit. */
export function maxBuyCost({
  price,
  quantity,
  feeBps,
  maxFills = 1,
}: {
  price: BN;
  quantity: BN;
  feeBps: number;
  maxFills?: number;
}) {
  const notional = price.mul(quantity);
  const roundedFee = (amount: BN) => amount.muln(feeBps).addn(9999).divn(10000);
  const fee = roundedFee(notional);
  if (maxFills <= 1 || quantity.lten(1)) return notional.add(fee);
  // Rounding per maker can cost one atom per extra fill. The fee also
  // cannot exceed rounding each contract separately at the limit price.
  const extra = BN.min(quantity, new BN(maxFills)).subn(1);
  return notional.add(BN.min(fee.add(extra), roundedFee(price).mul(quantity)));
}

/** What an order needs on top of the free balance (`deposit`), and how much
 * of that the wallet cannot cover (`walletShort`). A zero deposit means the
 * free balance already covers the order. */
export function fundingGap(needed: BN, free: BN, wallet: BN) {
  const deposit = needed.gt(free) ? needed.sub(free) : new BN(0);
  return {
    deposit,
    walletShort: deposit.gt(wallet) ? deposit.sub(wallet) : new BN(0),
  };
}

/** Tokens in a wallet's token account; 0 when the account does not exist.
 * A failed read throws: guessing 0 would report a balance the wallet has
 * as missing. */
export async function walletTokenAmount(
  connection: Pick<Connection, "getAccountInfo">,
  address: PublicKey,
) {
  const info = await connection.getAccountInfo(address, "confirmed");
  return info
    ? new BN(AccountLayout.decode(info.data).amount.toString())
    : new BN(0);
}

/** The deposit that brings free balance up to `needed`, or how much the
 * wallet is missing. A missing balance account counts as 0 free: the
 * order's own transaction creates it first. */
export async function depositShortfall(
  program: Program,
  owner: PublicKey,
  mint: PublicKey,
  needed: BN,
) {
  const walletToken = getAssociatedTokenAddressSync(mint, owner);
  const [balance, token] = await Promise.all([
    sharedAccounts(program).assetBalance.fetchNullable(
      assetBalancePda(owner, mint),
    ),
    walletTokenAmount(program.provider.connection, walletToken),
  ]);
  const free: BN = balance?.free ?? new BN(0);
  const { deposit, walletShort } = fundingGap(needed, free, token);
  if (deposit.isZero() || walletShort.gtn(0))
    return { deposit, walletShort, free, instruction: null };
  const instruction: TransactionInstruction = await program.methods
    .depositAsset(deposit)
    .accountsPartial({
      ...assetCustody(owner, mint),
      walletToken,
      tokenProgram: TOKEN_PROGRAM_ID,
    })
    .instruction();
  return { deposit, walletShort, free, instruction };
}

/** Program errors that mean "not enough free collateral". */
export const FUNDING_ERRORS = new Set([
  "InsufficientFreeBalance",
  "InsufficientCollateral",
]);
