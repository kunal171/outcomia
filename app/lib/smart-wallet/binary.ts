import { BN, type Program } from "@anchor-lang/core";
import { isMobileMint } from "../collateral-display";
import {
  PublicKey,
  SystemProgram,
  type Connection,
  type Keypair,
  type TransactionInstruction,
} from "@solana/web3.js";
import { fundingGap, maxBuyCost } from "../order-funding";
import { derivePredictionPositionPda, type PredictionPositionAccount } from "../prediction";
import {
  assetBalancePda,
  buildSharedTrade,
  MAX_SHARED_MATCHES,
  readSharedBook,
  validateSharedOrder,
  type AssetBalance,
  type SharedSnapshot,
  type Side,
} from "../shared";
import {
  approveMobileTrading,
  mobileOrderFits,
  relayMobileOrder,
  type MobileTradeFunding,
  type MobileTrading,
} from "./trading";
import { waitForMobileApproval } from "./approval";
import { collateralInstruction, readTradingCollateral } from "./collateral";

export type MobileBinaryOrder = {
  outcome: "yes" | "no";
  side: Side;
  price: BN;
  quantity: BN;
};

/** Builds the exact cash-ledger and deposit instructions for a buy shortfall. */
export async function planMobileTradeFunding(
  program: Program,
  wallet: MobileTrading,
  book: SharedSnapshot,
  order: MobileBinaryOrder,
): Promise<MobileTradeFunding | undefined> {
  validateSharedOrder(book.book, order.outcome, order.price, order.quantity);
  if (!wallet.inlineOrderSetup || order.side !== "bid") return;
  const mint = book.book.quoteMint.toBase58();
  if (!isMobileMint(mint)) throw new Error("Unsupported collateral mint");
  const collateral = await readTradingCollateral(mint);
  const needed = maxBuyCost({
    price: order.price,
    quantity: order.quantity,
    feeBps: book.takerFeeBps,
    maxFills: MAX_SHARED_MATCHES,
  });
  if (needed.bitLength() > 64) throw new Error("Order value exceeds the trading balance limit");
  const { deposit, walletShort } = fundingGap(needed, new BN(collateral.freeAtoms), new BN(collateral.walletAtoms));
  if (deposit.isZero()) return;
  if (walletShort.gtn(0) || !collateral.sponsorEnabled || collateral.hybrid || collateral.pending) {
    throw new Error("Add funds to your mobile trading balance in Wallet access.");
  }
  const owner = new PublicKey(wallet.authority);
  const instructions: TransactionInstruction[] = [];
  if (!collateral.initialized) instructions.push(await collateralInstruction(program, owner, mint));
  instructions.push(await collateralInstruction(program, owner, mint, deposit));
  return { mint, amountAtoms: deposit.toString(), instructions };
}

/** Initializes the position once, then plans the same public order used by browser wallets. */
export async function buildMobileBinaryOrder(
  connection: Connection,
  program: Program,
  wallet: MobileTrading,
  signer: Keypair,
  book: SharedSnapshot,
  order: MobileBinaryOrder,
) {
  const { market, quoteMint } = book.book;
  const owner = new PublicKey(wallet.authority);
  const address = derivePredictionPositionPda(market, owner);
  // These accounts may have just been created in a finalized approval.
  // Read the bank directly while the indexer catches up.
  const [fundsAccount, positionAccount] = await connection.getMultipleAccountsInfo(
    [assetBalancePda(owner, quoteMint), address],
    "finalized",
  );
  const funds = fundsAccount?.owner.equals(program.programId)
    ? program.coder.accounts.decode<AssetBalance>("assetBalance", fundsAccount.data)
    : null;
  const position = positionAccount?.owner.equals(program.programId)
    ? program.coder.accounts.decode<PredictionPositionAccount>("predictionPosition", positionAccount.data)
    : null;
  if (!funds || (order.side === "bid" && funds.free.isZero())) {
    throw new Error(
      "Add funds to your mobile trading balance in Wallet access.",
    );
  }
  const available =
    order.outcome === "yes" ? position?.yesFree : position?.noFree;
  if (order.side === "ask" && (!available || available.lt(order.quantity))) {
    throw new Error("You do not hold enough contracts to sell this amount.");
  }

  let live = book;
  if (!position) {
    const instruction = await program.methods
      .initializePredictionPosition()
      .accountsStrict({
        owner,
        market,
        position: address,
        systemProgram: SystemProgram.programId,
      })
      .instruction();
    const signature = wallet.inlineOrderSetup
      ? await relayMobileOrder(connection, wallet, signer, market, [instruction])
      : (await approveMobileTrading(wallet, { kind: "position", market, instruction })).signature;
    // Position rent and order/level rent have separate sponsorship caps.
    await waitForMobileApproval(connection, signature);
    const refreshed = await readSharedBook(program, market);
    if (!refreshed) throw new Error("Shared book is unavailable");
    live = refreshed;
  }
  return buildSharedTrade(
    program, live, owner, order.outcome, order.side, order.price,
    order.quantity, [], undefined, undefined, mobileOrderFits(connection, wallet, signer),
  );
}
