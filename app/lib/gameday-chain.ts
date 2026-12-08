/** Wallet transactions for staffed, tiered GameDay fixtures. */
import { type AnchorProvider, BN, type Program } from "@anchor-lang/core";
import {
  getAssociatedTokenAddressSync,
  TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import { PublicKey, SystemProgram, Transaction } from "@solana/web3.js";
import { assetCustody, assertSharedTransactionFits } from "./shared";
import type { Player } from "./team-pick";

export const GAME_DAY_STAKE = { ten: 10, fifty: 50, hundred: 100 } as const;
export type GameDayTier = keyof typeof GAME_DAY_STAKE;

const pda = (program: Program, seed: string, ...keys: Uint8Array[]) =>
  PublicKey.findProgramAddressSync(
    [Buffer.from(seed), ...keys],
    program.programId,
  )[0];

export async function gameDayDigest(value: string): Promise<number[]> {
  return Array.from(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)),
    ),
  );
}

export function rosterCommitment(players: readonly Player[]) {
  return gameDayDigest(
    JSON.stringify([
      "outcomia:gameday:roster:v1",
      players.map(({ id, name, number, position, club }) => [
        id,
        name,
        number,
        position,
        club,
      ]),
    ]),
  );
}

export function lineupCommitment(
  name: string,
  players: readonly string[],
  captain: string,
) {
  return gameDayDigest(
    JSON.stringify([
      "outcomia:gameday:lineup:v1",
      name.trim(),
      [...players].sort(),
      captain,
    ]),
  );
}

export const gameDayFixture = (program: Program, id: number[]) =>
  pda(program, "gameday_fixture", Uint8Array.from(id));
export const gameDayEntry = (
  program: Program,
  fixture: PublicKey,
  owner: PublicKey,
) => pda(program, "gameday_entry", fixture.toBytes(), owner.toBytes());
export const gameDayMatch = (
  program: Program,
  left: PublicKey,
  right: PublicKey,
) => pda(program, "gameday_match", left.toBytes(), right.toBytes());

type ChainFixture = {
  mint: PublicKey;
  kickoff: BN;
  fixtureId: number[];
  winnerFeeBps: number;
  rosterHash: number[];
  positions: number[];
};
export type ChainEntry = {
  owner: PublicKey;
  fixture: PublicKey;
  tier: Record<string, object>;
  lineupHash: number[];
  lineup: number;
  captain: number;
  invitee: PublicKey | null;
  autoMatch: boolean;
  refunded: boolean;
  matchup: PublicKey | null;
};
type Balance = { free: BN };
type GameDayAccounts = {
  gameDayFixture: { fetch(key: PublicKey): Promise<ChainFixture> };
  gameDayEntry: { fetchNullable(key: PublicKey): Promise<ChainEntry | null> };
  assetBalance: { fetchNullable(key: PublicKey): Promise<Balance | null> };
};

export function positionMasks(starters: readonly Player[]): number[] {
  return ["GK", "DEF", "MID", "FWD"].map((position) =>
    starters.reduce(
      (mask, player, index) =>
        mask | (player.position === position ? 1 << index : 0),
      0,
    ),
  );
}

export function lineupSlots(
  starters: readonly Player[],
  ids: readonly string[],
  captain: string,
) {
  const known = new Set(ids);
  return {
    lineup: starters.reduce(
      (mask, player, index) => mask | (known.has(player.id) ? 1 << index : 0),
      0,
    ),
    captain: starters.findIndex((player) => player.id === captain),
  };
}

export const gameDayAccounts = (program: Program) =>
  program.account as unknown as GameDayAccounts;

export async function verifyGameDayFixture(
  program: Program,
  address: PublicKey,
  fixture: {
    id: string;
    kickoff: number;
    starters: readonly Player[];
  },
) {
  const onchain = await gameDayAccounts(program).gameDayFixture.fetch(address);
  const id = await gameDayDigest(`outcomia:gameday:fixture:v1:${fixture.id}`);
  const roster = await rosterCommitment(fixture.starters);
  if (
    !gameDayFixture(program, id).equals(address) ||
    !equalBytes(onchain.fixtureId, id) ||
    !equalBytes(onchain.rosterHash, roster) ||
    !equalBytes(onchain.positions, positionMasks(fixture.starters)) ||
    onchain.kickoff.toNumber() * 1000 !== fixture.kickoff
  )
    throw new Error(
      "The Solana fixture does not match this roster or kickoff.",
    );
  return onchain;
}

const equalBytes = (a: number[], b: number[]) =>
  a.length === b.length && a.every((value, index) => value === b[index]);

async function send(program: Program, tx: Transaction, owner: PublicKey) {
  assertSharedTransactionFits(tx, owner);
  return (program.provider as AnchorProvider).sendAndConfirm(tx);
}

/** Top up only a shortfall. Deposit and lock are one transaction. On a retry,
 * verify the existing entry so a lost response cannot charge the wallet twice. */
export async function fundGameDay(
  program: Program,
  input: {
    fixture: PublicKey;
    mint: PublicKey;
    owner: PublicKey;
    tier: GameDayTier;
    hash: number[];
    lineup: number;
    captain: number;
    feeBps: number;
    invitee: PublicKey | null;
    autoMatch: boolean;
  },
) {
  const {
    fixture,
    mint,
    owner,
    tier,
    hash,
    lineup,
    captain,
    feeBps,
    invitee,
    autoMatch,
  } = input;
  const entry = gameDayEntry(program, fixture, owner);
  const accounts = gameDayAccounts(program);
  const existing = await accounts.gameDayEntry.fetchNullable(entry);
  if (existing) {
    if (
      existing.refunded ||
      !existing.owner.equals(owner) ||
      !existing.fixture.equals(fixture) ||
      !(tier in existing.tier) ||
      !equalBytes(existing.lineupHash, hash) ||
      existing.lineup !== lineup ||
      existing.captain !== captain ||
      existing.invitee?.toBase58() !== invitee?.toBase58() ||
      existing.autoMatch !== autoMatch
    )
      throw new Error(
        "This wallet already entered this fixture with different terms.",
      );
    return entry;
  }
  const cash = assetCustody(owner, mint);
  const balance = await accounts.assetBalance.fetchNullable(cash.assetBalance);
  const instructions = new Transaction();
  if (!balance) {
    instructions.add(
      await program.methods
        .initializeAssetBalance()
        .accountsPartial({
          ...cash,
          tokenProgram: TOKEN_PROGRAM_ID,
          systemProgram: SystemProgram.programId,
        })
        .instruction(),
    );
  }
  const shortfall = new BN(GAME_DAY_STAKE[tier] * 1_000_000).sub(
    balance?.free ?? new BN(0),
  );
  if (!shortfall.isNeg() && !shortfall.isZero()) {
    instructions.add(
      await program.methods
        .depositAsset(shortfall)
        .accountsPartial({
          ...cash,
          walletToken: getAssociatedTokenAddressSync(mint, owner),
          tokenProgram: TOKEN_PROGRAM_ID,
        })
        .instruction(),
    );
  }
  instructions.add(
    await program.methods
      .enterGameDay(
        { [tier]: {} },
        hash,
        lineup,
        captain,
        feeBps,
        invitee,
        autoMatch,
      )
      .accountsPartial({
        owner,
        fixture,
        assetBalance: cash.assetBalance,
        entry,
        systemProgram: SystemProgram.programId,
      })
      .instruction(),
  );
  await send(program, instructions, owner);
  return entry;
}

export async function pairPaidGameDay(
  program: Program,
  caller: PublicKey,
  fixture: PublicKey,
  left: PublicKey,
  right: PublicKey,
) {
  const pair = gameDayMatch(program, left, right);
  const current =
    await gameDayAccounts(program).gameDayEntry.fetchNullable(right);
  if (current?.matchup?.equals(pair)) return pair;
  await send(
    program,
    new Transaction().add(
      await program.methods
        .pairGameDay()
        .accountsPartial({
          caller,
          fixture,
          left,
          right,
          matchup: pair,
          systemProgram: SystemProgram.programId,
        })
        .instruction(),
    ),
    caller,
  );
  return pair;
}

export async function refundPaidGameDay(
  program: Program,
  caller: PublicKey,
  fixture: PublicKey,
  mint: PublicKey,
  entry: PublicKey,
  owner: PublicKey,
) {
  await send(
    program,
    new Transaction().add(
      await program.methods
        .refundGameDayEntry()
        .accountsPartial({
          caller,
          owner,
          fixture,
          entry,
          assetBalance: assetCustody(owner, mint).assetBalance,
        })
        .instruction(),
    ),
    caller,
  );
}

export async function settlePaidGameDay(
  program: Program,
  caller: PublicKey,
  fixture: PublicKey,
  mint: PublicKey,
  matchup: PublicKey,
  left: PublicKey,
  right: PublicKey,
) {
  const accounts = gameDayAccounts(program);
  const [a, b] = await Promise.all([
    accounts.gameDayEntry.fetchNullable(left),
    accounts.gameDayEntry.fetchNullable(right),
  ]);
  if (!a || !b) throw new Error("Match entries are unavailable.");
  await send(
    program,
    new Transaction().add(
      await program.methods
        .settleGameDay()
        .accountsPartial({
          fixture,
          matchup,
          left,
          right,
          leftBalance: assetCustody(a.owner, mint).assetBalance,
          rightBalance: assetCustody(b.owner, mint).assetBalance,
        })
        .instruction(),
    ),
    caller,
  );
}
