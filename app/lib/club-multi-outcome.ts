/** Club multi-outcome markets (#68): addresses and the club variants of the
 * multi-outcome instructions. The market, book, positions and orders use the
 * multi-outcome layouts; club instructions add the club binding, membership
 * records and the club fee split. */
import { BN, type Program } from "@anchor-lang/core";
import {
  PublicKey,
  SystemProgram,
  Transaction,
  type Connection,
  type TransactionInstruction,
} from "@solana/web3.js";
import { PROGRAM_ID } from "./solana";
import {
  TOKEN_PROGRAM_ID,
  deriveMarketMetadataPda,
  deriveVaultAuthorityPda,
  deriveVaultPda,
} from "./outcomia";
import {
  assetAuthorityPda,
  assetBalancePda,
  assetVaultPda,
  clubFeeConfigPda,
  clubMemberPda,
  type ClubTrading,
} from "./shared";
import {
  clubAccounts,
  clubMarketPda,
  clubMarketSettlementPda,
  clubMultiMarketPda,
  clubRulesPda,
  collateralMintPda,
  isClubMultiMarket,
  readClubRules,
} from "./clubs";
import { clubMarketPriceAccount } from "./club-deposits";
import { disputeConfigPda, marketDisputePda } from "./disputes";
import {
  custody,
  multiBookPda,
  multiPositionPda,
  transactionBytes,
  type Order,
  type Resolution,
  type Terms,
} from "./multi-outcome";
import {
  sha256,
  termsBufferPda,
  validateTerms,
} from "./multi-outcome-creation";

export { clubMultiMarketPda, isClubMultiMarket, clubMarketSettlementPda };

/** A wallet's membership record where the program reads it (members-only
 * markets), otherwise the optional-account sentinel. */
export function memberAccount(club: ClubTrading, wallet: PublicKey) {
  return club.membersOnly ? clubMemberPda(club.club, wallet) : PROGRAM_ID;
}

/** Whether `wallet` may enter a position: any wallet in a public club market,
 * only members in a members-only one. */
export const mayEnter = (club: ClubTrading, wallet: PublicKey) =>
  !club.membersOnly || club.members.has(wallet.toBase58());

/** The members-only error the program would return, explained before signing. */
export function requireEntry(club: ClubTrading, wallet: PublicKey) {
  if (!mayEnter(club, wallet))
    throw new Error(
      "Only club members can trade or split in this market. Join the club first.",
    );
}

/** The program's custody accounts for a club market. Splitting reads the
 * caller's membership; merging and redeeming never need it. */
export function clubCustody(
  market: PublicKey,
  owner: PublicKey,
  mint: PublicKey,
  club: ClubTrading,
) {
  return {
    ...custody(market, owner, mint),
    clubMarket: club.clubMarket,
    member: club.members.has(owner.toBase58())
      ? memberAccount(club, owner)
      : PROGRAM_ID,
  };
}

export const clubCompleteSetInstruction = (
  p: Program,
  market: PublicKey,
  owner: PublicKey,
  mint: PublicKey,
  club: ClubTrading,
  quantity: BN,
  split: boolean,
) =>
  p.methods
    .clubMultiOutcomeCompleteSet(quantity, split)
    .accountsStrict(clubCustody(market, owner, mint, club))
    .instruction();

export const clubRedeemInstruction = (
  p: Program,
  market: PublicKey,
  owner: PublicKey,
  mint: PublicKey,
  club: ClubTrading,
  quantities: BN[],
) =>
  p.methods
    .redeemClubMultiOutcome(quantities)
    .accountsStrict(clubCustody(market, owner, mint, club))
    .instruction();

/** Cancels an order. The owner can always cancel; in a members-only market
 * anyone can cancel the order of a wallet that left, with funds to the owner. */
export const clubCancelInstruction = (
  p: Program,
  canceller: PublicKey,
  market: PublicKey,
  mint: PublicKey,
  club: ClubTrading,
  order: { publicKey: PublicKey; account: Order },
) =>
  p.methods
    .cancelClubMultiOutcomeOrder()
    .accountsStrict({
      canceller,
      market,
      clubMarket: club.clubMarket,
      ownerMember: clubMemberPda(club.club, order.account.owner),
      book: multiBookPda(market),
      order: order.publicKey,
      cash: assetBalancePda(order.account.owner, mint),
      position: multiPositionPda(market, order.account.owner),
      previous: order.account.previous ?? PROGRAM_ID,
      next: order.account.next ?? PROGRAM_ID,
    })
    .instruction();

export const clubPositionInstruction = (
  p: Program,
  owner: PublicKey,
  market: PublicKey,
) =>
  p.methods
    .initializeClubMultiOutcomePosition()
    .accountsStrict({
      owner,
      market,
      position: multiPositionPda(market, owner),
      systemProgram: SystemProgram.programId,
    })
    .instruction();

// ----- Trading accounts used by the shared planner -----

/** Extra accounts of a club placement. */
export const clubPlaceAccounts = (club: ClubTrading, owner: PublicKey) => ({
  clubMarket: club.clubMarket,
  ownerMember: memberAccount(club, owner),
});

/** Extra accounts of a club fill (direct or full set). */
export const clubFillAccounts = (
  club: ClubTrading,
  taker: PublicKey,
  maker?: PublicKey,
) => ({
  clubMarket: club.clubMarket,
  clubFeeConfig: clubFeeConfigPda(),
  takerMember: memberAccount(club, taker),
  ...(maker ? { makerMember: memberAccount(club, maker) } : {}),
});

/** A full-set fill in a members-only market needs each maker's membership
 * record after the maker groups, in the same order. */
export const clubMakerRecords = (club: ClubTrading, makers: PublicKey[]) =>
  club.membersOnly
    ? makers.map((m) => ({
        pubkey: clubMemberPda(club.club, m),
        isSigner: false,
        isWritable: false,
      }))
    : [];

/** In a members-only market, an order whose owner left can't fill; anyone may
 * cancel it. The planner stops at such an order instead of signing a failure. */
export function requireMakers(club: ClubTrading, makers: PublicKey[]) {
  if (club.membersOnly && makers.some((m) => !club.members.has(m.toBase58())))
    throw new Error(
      "The next order belongs to a wallet that left the club, so it can't fill. Cancel it from the book first; anyone can.",
    );
}

// ----- Creation and management -----

/** Terms are always staged for club markets: chunks, then create. */
export async function clubCreationInstructions(
  p: Program,
  creator: PublicKey,
  club: PublicKey,
  id: Uint8Array,
  mint: PublicKey,
  termsBytes: Uint8Array,
  termsHash: number[],
  buffer: PublicKey,
  name: string,
  membersOnly: boolean,
  priceUpdate: PublicKey | null,
) {
  const uploads: TransactionInstruction[] = [];
  for (let offset = 0; offset < termsBytes.length; offset += 600)
    uploads.push(
      await p.methods
        .writeClubMultiOutcomeTerms(
          [...id],
          offset,
          Buffer.from(termsBytes.subarray(offset, offset + 600)),
        )
        .accountsStrict({
          authority: creator,
          club,
          member: clubMemberPda(club, creator),
          buffer,
          systemProgram: SystemProgram.programId,
        })
        .instruction(),
    );
  const market = clubMultiMarketPda(id);
  const create = await p.methods
    .createClubMultiOutcomeMarket(
      [...id],
      termsHash,
      name,
      membersOnly ? { membersOnly: {} } : { public: {} },
    )
    .accountsStrict({
      creator,
      club,
      creatorMember: clubMemberPda(club, creator),
      market,
      clubMarket: clubMarketPda(market),
      collateralMint: mint,
      collateral: collateralMintPda(mint),
      vaultAuthority: deriveVaultAuthorityPda(market),
      collateralVault: deriveVaultPda(market, mint),
      marketMetadata: deriveMarketMetadataPda(market),
      clubRules: clubRulesPda(),
      priceUpdate: priceUpdate ?? PROGRAM_ID,
      tokenProgram: TOKEN_PROGRAM_ID,
      systemProgram: SystemProgram.programId,
    })
    .remainingAccounts([{ pubkey: buffer, isSigner: false, isWritable: false }])
    .instruction();
  return { market, uploads, create };
}

/** The club form's transactions: the staged terms uploads, the creation and
 * the buffer's rent back. Club terms are always staged, and the creator is
 * the resolver with no fallback (club admins resolve). */
export async function clubCreationTransactions(
  p: Program,
  creator: PublicKey,
  club: PublicKey,
  id: Uint8Array,
  mint: PublicKey,
  terms: Terms,
  name: string,
  membersOnly: boolean,
  priceUpdate: PublicKey | null,
) {
  validateTerms(terms);
  if (!/^[\x20-\x7e]{1,64}$/.test(name) || name.trim() !== name)
    throw new Error("Use a printable name of 1–64 characters.");
  if (!terms.resolver.equals(creator) || terms.fallback)
    throw new Error(
      "Club markets have no fallback resolver; club admins resolve them",
    );
  const bytes = p.coder.types.encode("multiOutcomeTerms", terms),
    buffer = termsBufferPda(creator, id);
  const { market, uploads, create } = await clubCreationInstructions(
    p,
    creator,
    club,
    id,
    mint,
    bytes,
    await sha256(bytes),
    buffer,
    name,
    membersOnly,
    priceUpdate,
  );
  const wrap = (ix: TransactionInstruction) => {
    const tx = new Transaction().add(ix);
    transactionBytes(tx, creator);
    return tx;
  };
  return {
    market,
    uploads: uploads.map(wrap),
    create: wrap(create),
    cleanup: wrap(
      await p.methods
        .closeMultiOutcomeTerms()
        .accountsStrict({ authority: creator, buffer })
        .instruction(),
    ),
  };
}

const manageAccounts = (
  actor: PublicKey,
  market: PublicKey,
  club: PublicKey,
) => ({
  actor,
  clubMarket: clubMarketPda(market),
  market,
  actorMember: clubMemberPda(club, actor),
});

export const clubBookInstruction = (
  p: Program,
  actor: PublicKey,
  market: PublicKey,
  club: PublicKey,
) =>
  p.methods
    .initializeClubMultiOutcomeBook()
    .accountsStrict({
      ...manageAccounts(actor, market, club),
      book: multiBookPda(market),
      systemProgram: SystemProgram.programId,
    })
    .instruction();

/** Opening checks the club's deposit; a SOL deposit needs a fresh price. */
export const clubOpenInstruction = (
  p: Program,
  actor: PublicKey,
  market: PublicKey,
  club: PublicKey,
  priceUpdate: PublicKey | null,
) =>
  p.methods
    .openClubMultiOutcomeMarket()
    .accountsStrict({
      ...manageAccounts(actor, market, club),
      club,
      clubRules: clubRulesPda(),
      priceUpdate: priceUpdate ?? PROGRAM_ID,
    })
    .instruction();

export const clubCloseTradingInstruction = (
  p: Program,
  actor: PublicKey,
  market: PublicKey,
  club: PublicKey,
) =>
  p.methods
    .closeClubMultiOutcomeTrading()
    .accountsStrict(manageAccounts(actor, market, club))
    .instruction();

// ----- Resolution, fees and settlement -----

export const clubProposeInstruction = (
  p: Program,
  admin: PublicKey,
  market: PublicKey,
  club: PublicKey,
  outcome: Resolution | { invalid: object } | { winner: number[][] },
  evidenceUri: string,
  evidenceHash: number[],
  correction: boolean,
) =>
  p.methods
    .proposeClubMultiOutcome(outcome, evidenceUri, evidenceHash, correction)
    .accountsStrict({
      admin,
      clubMarket: clubMarketPda(market),
      market,
      adminMember: clubMemberPda(club, admin),
      disputeConfig: disputeConfigPda(),
      dispute: marketDisputePda(market),
      systemProgram: SystemProgram.programId,
    })
    .instruction();

export const clubAdvanceInstruction = (
  p: Program,
  market: PublicKey,
  action: number,
) =>
  p.methods
    .advanceClubMultiOutcome(action)
    .accountsStrict({ market, dispute: marketDisputePda(market) })
    .instruction();

export const clubSettleInstruction = (
  p: Program,
  payer: PublicKey,
  club: PublicKey,
  market: PublicKey,
) =>
  p.methods
    .settleClubMultiOutcomeMarket()
    .accountsStrict({
      payer,
      club,
      clubMarket: clubMarketPda(market),
      market,
      dispute: marketDisputePda(market),
      settlement: clubMarketSettlementPda(market),
      systemProgram: SystemProgram.programId,
    })
    .instruction();

const feeVault = (mint: PublicKey) => ({
  vaultAuthority: assetAuthorityPda(mint),
  assetVault: assetVaultPda(mint),
  tokenProgram: TOKEN_PROGRAM_ID,
});

/** The club owner withdraws the club's share of a market's fees. */
export const clubFeesInstruction = (
  p: Program,
  owner: PublicKey,
  club: PublicKey,
  market: PublicKey,
  mint: PublicKey,
  destination: PublicKey,
  amount: BN,
) =>
  p.methods
    .withdrawClubMultiOutcomeFees(amount)
    .accountsStrict({
      owner,
      club,
      clubMarket: clubMarketPda(market),
      market,
      mint,
      destination,
      ...feeVault(mint),
    })
    .instruction();

/** The super admin withdraws the protocol's share from a club book. */
export const clubBookFeesInstruction = (
  p: Program,
  superAdmin: PublicKey,
  protocolConfig: PublicKey,
  market: PublicKey,
  mint: PublicKey,
  destination: PublicKey,
  amount: BN,
) =>
  p.methods
    .withdrawClubMultiOutcomeBookFees(amount)
    .accountsStrict({
      superAdmin,
      protocolConfig,
      market,
      book: multiBookPda(market),
      mint,
      destination,
      ...feeVault(mint),
    })
    .instruction();

/** Mirrors the program: a resolved market, or an empty draft past close,
 * with the club's fees withdrawn. */
export function multiSettleState(
  m: {
    status: object;
    terms: { closeTs: BN };
    supplies: BN[];
    backingReserve: BN;
  },
  clubFees: BN,
  settled: boolean,
  now: number,
): "settled" | "fees" | "ready" | null {
  if (settled) return "settled";
  const finished =
    "resolved" in m.status ||
    ("draft" in m.status &&
      now >= m.terms.closeTs.toNumber() &&
      m.supplies.every((s) => s.isZero()) &&
      m.backingReserve.isZero());
  if (!finished) return null;
  return clubFees.isZero() ? "ready" : "fees";
}

/** The price account opening or creating a club market needs right now
 * (null for USDC deposits); fails as the program would when the club's
 * deposit is short. */
export async function clubPriceAccount(
  p: Program,
  connection: Connection,
  club: PublicKey,
) {
  const [account, rules] = await Promise.all([
    clubAccounts(p).club.fetchNullable(club),
    readClubRules(p),
  ]);
  if (!account) throw new Error("Club not found.");
  return clubMarketPriceAccount(connection, account, rules);
}
