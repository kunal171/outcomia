/** Everything a wallet must create before trading, planned as one transaction. */
import type { Program } from "@anchor-lang/core";
import {
  PublicKey,
  SystemProgram,
  Transaction,
  type AccountInfo,
  type TransactionInstruction,
} from "@solana/web3.js";
import { initializeClubPositionInstruction } from "./clubs";
import { multiPositionPda } from "./multi-outcome";
import { TOKEN_PROGRAM_ID } from "./outcomia";
import { derivePredictionPositionPda } from "./prediction";
import { TEST_USDC_MINT, TEST_USDC_SYMBOL } from "./collateral-display";
import { assetCustody } from "./shared";
import { clubPositionInstruction } from "./club-multi-outcome";
import type { AssetRow } from "./wallet-overview";

/** Shared balances are per token; a position is per prediction market. */
export interface SetupTarget {
  mints: PublicKey[];
  position?: {
    kind: "binary" | "club" | "multi" | "club-multi";
    market: PublicKey;
  };
}
export interface SetupAccount {
  kind: "balance" | "position" | "vault";
  address: PublicKey;
  /** Balances only: the token this balance holds. */
  mint?: PublicKey;
  space: number;
}

const TOKEN_ACCOUNT_SPACE = 165;
const BALANCE_SPACE = 8 + 32 + 32 + 8 + 8 + 1;
const POSITION_SPACE = {
  binary: 121,
  club: 121,
  multi: 201,
  "club-multi": 201,
};

/** All accounts the target needs, in creation order and without repeats. */
export function setupAccounts(owner: PublicKey, target: SetupTarget) {
  const accounts: SetupAccount[] = [];
  const mints = new Map(target.mints.map((mint) => [mint.toBase58(), mint]));
  for (const mint of mints.values()) {
    const custody = assetCustody(owner, mint);
    accounts.push({
      kind: "balance",
      address: custody.assetBalance,
      mint,
      space: BALANCE_SPACE,
    });
    // The first wallet to use a token also pays for its shared vault.
    accounts.push({
      kind: "vault",
      address: custody.assetVault,
      mint,
      space: TOKEN_ACCOUNT_SPACE,
    });
  }
  if (target.position) {
    const { kind, market } = target.position;
    accounts.push({
      kind: "position",
      address:
        kind === "multi" || kind === "club-multi"
          ? multiPositionPda(market, owner)
          : derivePredictionPositionPda(market, owner),
      space: POSITION_SPACE[kind],
    });
  }
  return accounts;
}

/** Accounts still to create. Lamports sent to an address beforehand don't make
 * it initialized, so an account counts only when the right program owns it. */
export function missingAccounts(
  programId: PublicKey,
  accounts: SetupAccount[],
  infos: (AccountInfo<unknown> | null)[],
) {
  const missing = accounts.filter((account, i) => {
    const expected = account.kind === "vault" ? TOKEN_PROGRAM_ID : programId;
    return !infos[i]?.owner.equals(expected);
  });
  // A vault is created with a balance, never by itself.
  return missing.filter(
    (account) =>
      account.kind !== "vault" ||
      missing.some(
        (other) =>
          other.kind === "balance" && other.mint!.equals(account.mint!),
      ),
  );
}

/** Reads chain state directly: a lagging index must not repeat an `init`. */
export async function readMissing(
  program: Program,
  owner: PublicKey,
  target: SetupTarget,
) {
  const accounts = setupAccounts(owner, target);
  const infos = await program.provider.connection.getMultipleAccountsInfo(
    accounts.map((account) => account.address),
    "confirmed",
  );
  return missingAccounts(program.programId, accounts, infos);
}

/** Instructions an order must run first: whatever the target still lacks.
 * Orders send them in their own transaction, so nobody sets up by hand. */
export async function orderSetupInstructions(
  program: Program,
  owner: PublicKey,
  target: SetupTarget,
) {
  const missing = await readMissing(program, owner, target);
  if (!missing.length) return [];
  return (await buildSetup(program, owner, target, missing)).transaction
    .instructions;
}

/** One transaction for the missing accounts. `omitted` counts balances that
 * would not fit the packet; they stay missing and are offered again. The
 * position comes first, so it is never the account left out. */
export async function buildSetup(
  program: Program,
  owner: PublicKey,
  target: SetupTarget,
  missing: SetupAccount[],
) {
  const instructions: TransactionInstruction[] = [];
  const { position } = target;
  if (position && missing.some((account) => account.kind === "position")) {
    const address = missing.find((a) => a.kind === "position")!.address;
    const accounts = {
      owner,
      market: position.market,
      position: address,
      systemProgram: SystemProgram.programId,
    };
    instructions.push(
      position.kind === "club"
        ? await initializeClubPositionInstruction(
            program,
            owner,
            position.market,
            address,
          )
        : position.kind === "club-multi"
          ? await clubPositionInstruction(program, owner, position.market)
          : position.kind === "multi"
            ? await program.methods
                .initializeMultiOutcomePosition()
                .accountsStrict(accounts)
                .instruction()
            : await program.methods
                .initializePredictionPosition()
                .accountsStrict(accounts)
                .instruction(),
    );
  }
  for (const account of missing)
    if (account.kind === "balance")
      instructions.push(
        await program.methods
          .initializeAssetBalance()
          .accountsStrict({
            ...assetCustody(owner, account.mint!),
            tokenProgram: TOKEN_PROGRAM_ID,
            systemProgram: SystemProgram.programId,
          })
          .instruction(),
      );
  let count = instructions.length;
  while (count > 0 && !fits(instructions.slice(0, count), owner)) count--;
  const transaction = new Transaction();
  if (count > 0) transaction.add(...instructions.slice(0, count));
  return {
    transaction,
    omitted: instructions.length - count,
  };
}

function fits(instructions: TransactionInstruction[], owner: PublicKey) {
  const tx = new Transaction().add(...instructions);
  tx.feePayer = owner;
  tx.recentBlockhash = PublicKey.default.toBase58();
  try {
    tx.serialize({ requireAllSignatures: false, verifySignatures: false });
    return true;
  } catch {
    return false;
  }
}

/** Rent the wallet pays, in lamports. */
export async function setupRent(program: Program, missing: SetupAccount[]) {
  const { connection } = program.provider;
  const sizes = [...new Set(missing.map((account) => account.space))];
  const rents = await Promise.all(
    sizes.map((size) => connection.getMinimumBalanceForRentExemption(size)),
  );
  return missing.reduce(
    (total, account) => total + rents[sizes.indexOf(account.space)],
    0,
  );
}

/** Tokens that back prediction markets. A new wallet holds none of them yet,
 * so they are offered even without an asset row. */
const COLLATERAL = [
  { mint: new PublicKey(TEST_USDC_MINT), symbol: TEST_USDC_SYMBOL },
  {
    mint: new PublicKey("4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU"),
    symbol: "USDC",
  },
];
/** Balance accounts that fit one legacy transaction without a position. */
export const MAX_SETUP_BALANCES = 5;

/** Tokens the wallet page sets up: the prediction collateral, then listed
 * tokens the wallet holds. Limited to what one transaction can create. */
export function walletSetupAssets(assets: AssetRow[]) {
  const held = assets.filter(
    (row) =>
      row.tokenProgram.equals(TOKEN_PROGRAM_ID) &&
      row.wallet?.gtn(0) &&
      // Any shared funds mean the balance account already exists.
      !row.available?.gtn(0) &&
      !row.inOrders?.gtn(0) &&
      !COLLATERAL.some((token) => token.mint.equals(row.mint)),
  );
  return [
    ...COLLATERAL,
    ...held.map(({ mint, symbol }) => ({ mint, symbol })),
  ].slice(0, MAX_SETUP_BALANCES);
}
