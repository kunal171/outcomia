/** Direct challenges: a stake on one side of a public binary market that only
 * one key can accept, either a friend's wallet or a one-time key carried in
 * the link. Unlike callouts they never touch the order book. */
import { BN, utils, type Program } from "@anchor-lang/core";
import outcomiaIdl from "../idl/outcomia.json";
import {
  Keypair,
  PublicKey,
  SystemProgram,
  type TransactionInstruction,
} from "@solana/web3.js";
import { otherOutcome, type CalloutOutcome } from "./callouts";
import { TOKEN_PROGRAM_ID, deriveVaultPda } from "./outcomia";
import { derivePredictionPositionPda } from "./prediction";
import { assetAuthorityPda, assetBalancePda, assetVaultPda } from "./shared";

/** Direct challenges need the program upgrade and an indexer whose IDL knows
 * the Challenge account; an older indexer stalls while one is open. */
export const DIRECT_CHALLENGES_ENABLED =
  process.env.NEXT_PUBLIC_DIRECT_CHALLENGES_ENABLED === "true";

export interface ChallengeAccount {
  market: PublicKey;
  creator: PublicKey;
  challengeId: BN;
  invitee: PublicKey;
  outcome: { yes?: object; no?: object };
  price: BN;
  quantity: BN;
  stake: BN;
  createdAt: BN;
  bump: number;
}

/** Byte offsets in a Challenge account: creator after the discriminator and
 * market, invitee after the creator and the u64 id. */
export const CHALLENGE_CREATOR_OFFSET = 8 + 32;
export const CHALLENGE_INVITEE_OFFSET = 8 + 32 + 32 + 8;
export const CHALLENGE_DISCRIMINATOR = utils.bytes.bs58.encode(
  Buffer.from(
    (
      outcomiaIdl.accounts.find((a) => a.name === "Challenge") as {
        discriminator: number[];
      }
    ).discriminator,
  ),
);

/** Open challenges `wallet` made or was invited to by wallet, read from the
 * chain. `program` is any reader of the Outcomia program. */
export async function openChallengesFor(program: Program, wallet: PublicKey) {
  const query = (offset: number) =>
    program.provider.connection.getProgramAccounts(program.programId, {
      commitment: "confirmed",
      filters: [
        { memcmp: { offset: 0, bytes: CHALLENGE_DISCRIMINATOR } },
        { memcmp: { offset, bytes: wallet.toBase58() } },
      ],
    });
  const [made, received] = await Promise.all([
    query(CHALLENGE_CREATOR_OFFSET),
    query(CHALLENGE_INVITEE_OFFSET),
  ]);
  const decode = (data: Buffer) =>
    program.coder.accounts.decode("challenge", data) as ChallengeAccount;
  return [...made, ...received].map((r) => ({
    address: r.pubkey,
    account: decode(r.account.data),
    incoming: !decode(r.account.data).creator.equals(wallet),
  }));
}

export const challengePda = (
  programId: PublicKey,
  market: PublicKey,
  creator: PublicKey,
  id: BN,
) =>
  PublicKey.findProgramAddressSync(
    [
      Buffer.from("challenge"),
      market.toBuffer(),
      creator.toBuffer(),
      id.toArrayLike(Buffer, "le", 8),
    ],
    programId,
  )[0];

/** A random u64, so a creator's challenges never collide. */
export function newChallengeId() {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  return new BN(bytes, "le");
}

/** Link path; a link-key challenge carries the secret after `#`, which
 * browsers never send to the server. */
export function challengePath(
  market: PublicKey,
  creator: PublicKey,
  id: BN,
  linkKey?: Keypair,
) {
  const path = `/d/${market.toBase58()}/${creator.toBase58()}/${id.toString()}`;
  return linkKey
    ? `${path}#k=${utils.bytes.bs58.encode(linkKey.secretKey)}`
    : path;
}

/** The link key from a `#k=` fragment, or null when it is missing or broken. */
export function linkKeyFromHash(hash: string) {
  const match = /(?:^#|&)k=([1-9A-HJ-NP-Za-km-z]+)/.exec(hash);
  if (!match) return null;
  try {
    const secret = utils.bytes.bs58.decode(match[1]);
    return secret.length === 64 ? Keypair.fromSecretKey(secret) : null;
  } catch {
    return null;
  }
}

export const challengeOutcome = (c: Pick<ChallengeAccount, "outcome">) =>
  ("yes" in c.outcome ? "yes" : "no") as CalloutOutcome;

/** Both stakes in collateral atoms. No fee is charged on challenges. */
export function challengeTerms(
  c: Pick<ChallengeAccount, "outcome" | "price" | "quantity" | "stake">,
  payout: BN,
) {
  const total = payout.mul(c.quantity);
  return {
    creatorOutcome: challengeOutcome(c),
    acceptorOutcome: otherOutcome(challengeOutcome(c)),
    creatorStake: c.stake,
    acceptorStake: total.sub(c.stake),
    payout: total,
  };
}

/** Who may accept, given the connected wallet and any link key. */
export function canAccept(
  c: Pick<ChallengeAccount, "creator" | "invitee">,
  wallet: PublicKey | null,
  linkKey: Keypair | null,
) {
  if (!wallet || wallet.equals(c.creator)) return false;
  return wallet.equals(c.invitee) || !!linkKey?.publicKey.equals(c.invitee);
}

export function createChallengeInstruction(
  program: Program,
  args: {
    creator: PublicKey;
    market: PublicKey;
    mint: PublicKey;
    id: BN;
    outcome: CalloutOutcome;
    price: BN;
    quantity: BN;
    invitee: PublicKey;
  },
): Promise<TransactionInstruction> {
  const { creator, market, mint, id } = args;
  return program.methods
    .createChallenge(
      id,
      { [args.outcome]: {} },
      args.price,
      args.quantity,
      args.invitee,
    )
    .accountsStrict({
      creator,
      market,
      creatorPosition: derivePredictionPositionPda(market, creator),
      mint,
      creatorBalance: assetBalancePda(creator, mint),
      challenge: challengePda(program.programId, market, creator, id),
      systemProgram: SystemProgram.programId,
    })
    .instruction();
}

export function acceptChallengeInstruction(
  program: Program,
  args: {
    acceptor: PublicKey;
    /** The acceptor's wallet, or the link key's public key. */
    invite: PublicKey;
    challenge: PublicKey;
    account: ChallengeAccount;
    mint: PublicKey;
  },
): Promise<TransactionInstruction> {
  const { acceptor, account: c, mint } = args;
  return program.methods
    .acceptChallenge()
    .accountsStrict({
      acceptor,
      invite: args.invite,
      creator: c.creator,
      market: c.market,
      challenge: args.challenge,
      creatorPosition: derivePredictionPositionPda(c.market, c.creator),
      creatorBalance: assetBalancePda(c.creator, mint),
      acceptorPosition: derivePredictionPositionPda(c.market, acceptor),
      acceptorBalance: assetBalancePda(acceptor, mint),
      mint,
      assetAuthority: assetAuthorityPda(mint),
      assetVault: assetVaultPda(mint),
      marketVault: deriveVaultPda(c.market, mint),
      tokenProgram: TOKEN_PROGRAM_ID,
    })
    .instruction();
}

export function cancelChallengeInstruction(
  program: Program,
  args: {
    signer: PublicKey;
    challenge: PublicKey;
    account: ChallengeAccount;
    mint: PublicKey;
  },
): Promise<TransactionInstruction> {
  const { account: c, mint } = args;
  return program.methods
    .cancelChallenge()
    .accountsStrict({
      signer: args.signer,
      creator: c.creator,
      market: c.market,
      challenge: args.challenge,
      mint,
      creatorBalance: assetBalancePda(c.creator, mint),
    })
    .instruction();
}

/** How a closed challenge ended, from its last transaction's logs. */
export function closedHow(logs: string[] | null | undefined) {
  if (!logs) return null;
  if (logs.some((l) => l.includes("Instruction: AcceptChallenge")))
    return "accepted";
  if (logs.some((l) => l.includes("Instruction: CancelChallenge")))
    return "canceled";
  return null;
}
