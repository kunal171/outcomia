import {
  createAssociatedTokenAccountIdempotentInstruction,
  createTransferCheckedInstruction,
  getAssociatedTokenAddressSync,
  unpackAccount,
  unpackMint,
} from "@solana/spl-token";
import { PublicKey, SystemProgram, Transaction, type Connection } from "@solana/web3.js";
import { isMobileMint, TEST_USDC_MINT, type MobileMint } from "../collateral-display";
import { parseTokenAmount, TOKEN_PROGRAM_ID } from "../outcomia";

export type MobileFunding = {
  address: PublicKey;
  decimals: number;
} & (
  | { status: "missing" }
  | { status: "frozen" | "ready"; amount: bigint }
);

/** Read the mint and canonical token account together. The indexer currently
 * projects the exchange accounts, while this SPL account is read directly. */
export async function readMobileFunding(connection: Connection, authority: PublicKey,
  asset: MobileMint = TEST_USDC_MINT,
): Promise<MobileFunding> {
  if (!isMobileMint(asset)) throw new Error("Unsupported collateral mint");
  const mint = new PublicKey(asset);
  const address = getAssociatedTokenAddressSync(mint, authority, true, TOKEN_PROGRAM_ID);
  const [mintInfo, tokenInfo] = await connection.getMultipleAccountsInfo([mint, address], "confirmed");
  const { decimals, isInitialized } = unpackMint(mint, mintInfo, TOKEN_PROGRAM_ID);
  if (!isInitialized) throw new Error("The selected token mint is unavailable");
  if (!tokenInfo || (tokenInfo.owner.equals(SystemProgram.programId)
    && tokenInfo.data.length === 0 && !tokenInfo.executable)) {
    return { address, decimals, status: "missing" };
  }

  const token = unpackAccount(address, tokenInfo, TOKEN_PROGRAM_ID);
  if (!token.isInitialized || !token.owner.equals(authority) || !token.mint.equals(mint)) {
    throw new Error("The mobile wallet token account could not be verified");
  }
  return { address, decimals, status: token.isFrozen ? "frozen" : "ready", amount: token.amount };
}

/** The sender pays any ATA rent and signs only the transfer from their own balance. */
export async function buildMobileFundingTransfer(
  connection: Connection,
  sender: PublicKey,
  authority: PublicKey,
  amount: string,
  asset: MobileMint = TEST_USDC_MINT,
) {
  const funding = await readMobileFunding(connection, authority, asset);
  const mint = new PublicKey(asset);
  if (sender.equals(authority)) throw new Error("Connect the wallet sending the tokens");
  if (funding.status === "frozen") throw new Error("The mobile wallet token account is frozen");
  const atoms = parseTokenAmount(amount, funding.decimals, "Amount");
  const { value } = await connection.getParsedTokenAccountsByOwner(sender, { mint }, "confirmed");
  const source = value.find(({ account }) => {
    const info = account.data.parsed?.info;
    const balance = info?.tokenAmount?.amount;
    return account.owner.equals(TOKEN_PROGRAM_ID)
      && info?.owner === sender.toBase58()
      && info.mint === mint.toBase58()
      && info.state === "initialized"
      && info.tokenAmount?.decimals === funding.decimals
      && typeof balance === "string"
      && /^\d{1,20}$/.test(balance)
      && BigInt(balance) >= BigInt(atoms.toString(10));
  });
  if (!source) throw new Error("No spendable selected token account has enough funds");

  return new Transaction().add(
    createAssociatedTokenAccountIdempotentInstruction(
      sender, funding.address, authority, mint, TOKEN_PROGRAM_ID,
    ),
    createTransferCheckedInstruction(
      source.pubkey, mint, funding.address, sender, BigInt(atoms.toString(10)), funding.decimals,
    ),
  );
}
