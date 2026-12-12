import type { BN, Program } from "@anchor-lang/core";
import {
  PublicKey,
  SystemProgram,
  type Connection,
  type Keypair,
} from "@solana/web3.js";
import { getOutcomiaAccounts } from "../outcomia";
import { derivePredictionPositionPda } from "../prediction";
import {
  assetBalancePda,
  buildSharedTrade,
  readSharedBook,
  sharedAccounts,
  type SharedSnapshot,
  type Side,
} from "../shared";
import {
  approveMobileTrading,
  mobileOrderFits,
  type MobileTrading,
} from "./trading";
import { waitForMobileApproval } from "./approval";

/** Initializes the position once, then plans the same public order used by browser wallets. */
export async function buildMobileBinaryOrder(
  connection: Connection,
  program: Program,
  wallet: MobileTrading,
  signer: Keypair,
  book: SharedSnapshot,
  order: { outcome: "yes" | "no"; side: Side; price: BN; quantity: BN },
) {
  const { market, quoteMint } = book.book;
  const owner = new PublicKey(wallet.authority);
  const address = derivePredictionPositionPda(market, owner);
  const accounts = getOutcomiaAccounts(program);
  const [funds, position] = await Promise.all([
    sharedAccounts(program).assetBalance.fetchNullable(
      assetBalancePda(owner, quoteMint),
    ),
    accounts.predictionPosition.fetchNullable(address),
  ]);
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
    const approved = await approveMobileTrading(wallet, {
      kind: "position",
      market,
      instruction,
    });
    await waitForMobileApproval(connection, approved.signature);

    // Passkey approval takes time. Build from the latest order ID and FIFO heads.
    const refreshed = await readSharedBook(program, market);
    if (!refreshed) throw new Error("Shared book is unavailable");
    live = refreshed;
  }
  return buildSharedTrade(
    program,
    live,
    owner,
    order.outcome,
    order.side,
    order.price,
    order.quantity,
    [],
    undefined,
    undefined,
    mobileOrderFits(connection, wallet, signer),
  );
}
