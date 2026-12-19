import type { MobileMint } from "../collateral-display";
import { Buffer } from "buffer";
import {
  Connection,
  Keypair,
  PublicKey,
  SystemInstruction,
  SystemProgram,
  Transaction,
  TransactionMessage,
  VersionedTransaction,
  type TransactionInstruction,
} from "@solana/web3.js";
import { callWalletAuth } from "../auth/client";
import { sponsoredApproval, waitForMobileApproval, type ApprovalOptions } from "./approval";
import {
  fromBase64url,
  setupPayload,
  toBase64url,
  tradeFundingPayload,
} from "./proofs";
import { smartWalletProgram, tradeInstruction } from "./program";
import { mobileTradingKey, rememberMobileTradingKey } from "./session-key";

const path = "smart-wallet/trading";
const SESSION_SECONDS = 10 * 60;

export type MobileTrading = {
  sponsorEnabled: boolean;
  collateralSponsorEnabled?: boolean;
  inlineOrderSetup?: boolean;
  wallet: string;
  program: string;
  authority: string;
  nonce: string;
  hybrid: boolean;
  session: string | null;
  chainTime: number;
  sessionExpiresAt: number;
  pending: boolean;
};

export function readMobileTrading(signal?: AbortSignal) {
  return callWalletAuth<MobileTrading>(path, undefined, signal, 8_000);
}

export type MobileTradeFunding = {
  mint: MobileMint;
  amountAtoms: string;
  instructions: TransactionInstruction[];
};

type Action =
  | { kind: "start"; session: Keypair; funding?: MobileTradeFunding }
  | { kind: "end" }
  | {
      kind: "position";
      market: PublicKey;
      instruction: TransactionInstruction;
    };

/** Approve only the key, expiry or market position the browser requested. */
export async function approveMobileTrading(
  wallet: MobileTrading,
  action: Action,
) {
  const request =
    action.kind === "start"
      ? {
        kind: action.kind,
        session: action.session.publicKey.toBase58(),
        sessionSeconds: SESSION_SECONDS,
        mint: action.funding?.mint,
        depositAtoms: action.funding?.amountAtoms,
      }
      : action.kind === "position"
        ? { kind: action.kind, market: action.market.toBase58() }
        : { kind: action.kind };
  const options = await callWalletAuth<
    ApprovalOptions & {
      nonce: string;
      sessionExpiresAt: number | null;
      chainTime?: number;
    }
  >(path + "/options", request, undefined, 8_000);
  const expiry = options.sessionExpiresAt;
  const observedTime = options.chainTime ?? wallet.chainTime;
  const payload =
    action.kind === "start"
      ? await tradeFundingPayload(
          action.session.publicKey,
          BigInt(expiry ?? 0),
          action.funding?.instructions ?? [],
        )
      : action.kind === "position"
        ? await setupPayload(action.instruction)
        : new Uint8Array(32);
  if (
    options.wallet !== wallet.wallet ||
    options.program !== wallet.program ||
    toBase64url(Buffer.from(payload)) !== options.payload ||
    (action.kind === "start" &&
      (!expiry ||
        expiry <= wallet.chainTime ||
        expiry <= observedTime ||
        expiry > observedTime + SESSION_SECONDS))
  ) {
    throw new Error("The passkey approval does not match this trading request");
  }
  const code = action.kind === "start" ? (action.funding ? 8 : 1) : action.kind === "end" ? 2 : 3;
  const proof = await sponsoredApproval(options, code, BigInt(options.nonce));
  return callWalletAuth<{ signature: string }>(
    path,
    {
      action:
        action.kind === "start"
          ? { ...request, sessionExpiresAt: expiry }
          : request,
      proof,
    },
    undefined,
    16_000,
  );
}

/** Resume the existing browser key or authorize one as part of order submission. */
export async function prepareMobileOrderSession(
  connection: Connection,
  profile: string,
  wallet: MobileTrading,
  funding?: MobileTradeFunding,
) {
  const existing = mobileTradingKey(profile, wallet);
  if (existing && !funding && wallet.sessionExpiresAt - wallet.chainTime > 15) {
    return { wallet, signer: existing };
  }
  if (!wallet.sponsorEnabled || wallet.hybrid || wallet.pending) {
    throw new Error("A mobile trading approval is unavailable. Check Wallet access and try again.");
  }
  const signer = Keypair.generate();
  const approval = await approveMobileTrading(wallet, { kind: "start", session: signer, funding });
  rememberMobileTradingKey(profile, wallet, signer);
  await waitForMobileApproval(connection, approval.signature);
  const verified = await readMobileTrading();
  if (verified.authority !== wallet.authority || mobileTradingKey(profile, verified) !== signer) {
    throw new Error("The trading session changed. Review the order before trying again.");
  }
  return { wallet: verified, signer };
}

type Quote = {
  transaction: string;
  quote: string;
  expiresAt: number;
  blockhash: string;
  lastValidBlockHeight: number;
};

/** Counts space for the session signer, fee payer, PDA wrapper and possible rent transfer. */
export function mobileOrderFits(
  connection: Connection,
  wallet: MobileTrading,
  signer: Keypair,
) {
  const payer = Keypair.generate().publicKey;
  const authority = new PublicKey(wallet.authority);
  const program = smartWalletProgram(connection, new PublicKey(wallet.program));
  const config = new PublicKey(wallet.wallet);
  return async (exchange: TransactionInstruction[]) => {
    const instructions = await Promise.all(
      exchange.map((ix) =>
        tradeInstruction(
          program,
          {
            authority,
            wallet: config,
            outcomiaProgram: ix.programId,
          },
          signer.publicKey,
          ix,
        ),
      ),
    );
    const rent = SystemProgram.transfer({
      fromPubkey: payer,
      toPubkey: authority,
      lamports: 1,
    });
    const packet = new Transaction({
      feePayer: payer,
      recentBlockhash: PublicKey.default.toBase58(),
    }).add(rent, ...instructions);
    try {
      packet.serialize({
        requireAllSignatures: false,
        verifySignatures: false,
      });
      return true;
    } catch {
      return false;
    }
  };
}

/** Verify the sponsor-added rent transfer and exact CPI contents before signing. */
async function checkQuote(
  connection: Connection,
  wallet: MobileTrading,
  signer: Keypair,
  quote: Quote,
  exchange: TransactionInstruction[],
) {
  const tx = VersionedTransaction.deserialize(fromBase64url(quote.transaction));
  const authority = new PublicKey(wallet.authority);
  const program = smartWalletProgram(connection, new PublicKey(wallet.program));
  const expected = await Promise.all(
    exchange.map((instruction) =>
      tradeInstruction(
        program,
        {
          authority,
          wallet: new PublicKey(wallet.wallet),
          outcomiaProgram: instruction.programId,
        },
        signer.publicKey,
        instruction,
      ),
    ),
  );
  const message = TransactionMessage.decompile(tx.message);
  const instructions = [...message.instructions];
  const invalid = () =>
    new Error("The sponsored transaction does not match this order");
  if (
    tx.version !== "legacy" ||
    tx.message.header.numRequiredSignatures !== 2 ||
    !tx.message.staticAccountKeys[1]?.equals(signer.publicKey) ||
    message.recentBlockhash !== quote.blockhash ||
    message.payerKey.equals(authority)
  )
    throw invalid();
  if (instructions[0]?.programId.equals(SystemProgram.programId)) {
    const rent = SystemInstruction.decodeTransfer(instructions.shift()!);
    if (
      !rent.fromPubkey.equals(message.payerKey) ||
      !rent.toPubkey.equals(authority) ||
      rent.lamports > BigInt(5_000_000)
    )
      throw invalid();
  }
  if (
    expected.length !== instructions.length ||
    expected.some((ix, index) => {
      const actual = instructions[index];
      return (
        !ix.programId.equals(actual.programId) ||
        !ix.data.equals(actual.data) ||
        ix.keys.length !== actual.keys.length ||
        ix.keys.some(
          (account, key) => !account.pubkey.equals(actual.keys[key].pubkey),
        )
      );
    })
  )
    throw invalid();
  return tx;
}

export async function relayMobileOrder(
  connection: Connection,
  wallet: MobileTrading,
  signer: Keypair,
  market: PublicKey,
  exchange: TransactionInstruction[],
) {
  const quote = await callWalletAuth<Quote>(
    path + "/order/quote",
    {
      market: market.toBase58(),
      session: signer.publicKey.toBase58(),
      instructions: exchange.map((ix) => ({
        data: toBase64url(ix.data),
        accounts: ix.keys
          .slice(1)
          .map((key) => ({
            address: key.pubkey.toBase58(),
            writable: key.isWritable,
          })),
      })),
    },
    undefined,
    15_000,
  );
  const tx = await checkQuote(connection, wallet, signer, quote, exchange);
  tx.sign([signer]);
  const { signature } = await callWalletAuth<{ signature: string }>(
    path + "/order",
    {
      transaction: toBase64url(Buffer.from(tx.serialize())),
      quote: quote.quote,
      expiresAt: quote.expiresAt,
      lastValidBlockHeight: quote.lastValidBlockHeight,
    },
    undefined,
    15_000,
  );
  const abortSignal = AbortSignal.timeout(32_000);
  try {
    const result = await connection.confirmTransaction(
      {
        signature,
        blockhash: quote.blockhash,
        lastValidBlockHeight: quote.lastValidBlockHeight,
        abortSignal,
      },
      "confirmed",
    );
    if (result.value.err)
      throw new Error(
        "Solana rejected the order. Refresh the book before retrying.",
      );
  } catch (cause) {
    if (abortSignal.aborted)
      throw new Error(
        "Solana is still confirming your order. Check your open orders before retrying.",
      );
    throw cause;
  }
  return signature;
}
