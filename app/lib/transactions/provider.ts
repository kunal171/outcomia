import { AnchorProvider, utils } from "@anchor-lang/core";
import {
  PublicKey,
  Transaction,
  VersionedTransaction,
  SendTransactionError,
  type Connection,
  type Signer,
} from "@solana/web3.js";
import { explainError, FriendlyError } from "./errors";
import {
  activeTransactionId,
  beginTransaction,
  updateTransaction,
} from "./status";
import { transactionKind } from "./tracking";
import { INDEXER_ENABLED } from "../graphql/client";
import {
  rememberBroadcast,
  forgetRejectedBroadcast,
  sendWithIndexedReceipt,
} from "../graphql/receipts";

type Wallet = ConstructorParameters<typeof AnchorProvider>[1];

/** Every app transaction: simulated before the wallet opens, followed by the
 * status panel, and failing with a plain message (raw text in `cause`). */
export function createGuardedProvider(connection: Connection, wallet: Wallet) {
  const provider = buildProvider(connection, watchSigning(wallet));
  const send = provider.sendAndConfirm.bind(provider);
  provider.sendAndConfirm = async (transaction, signers, opts) => {
    const id = beginTransaction(transactionKind(transaction));
    try {
      await preflight(connection, wallet.publicKey, transaction, signers);
      const signature = await send(transaction, signers, opts);
      updateTransaction(id, { stage: "confirmed", signature });
      return signature;
    } catch (cause) {
      const explained = explainError(cause);
      updateTransaction(id, { stage: "failed", error: explained });
      throw new FriendlyError(explained, { cause });
    }
  };
  return provider;
}

/** Marks the panel while the wallet is open, and once it has signed. */
function watchSigning(wallet: Wallet): Wallet {
  const around =
    <A extends unknown[], R>(sign: (...args: A) => Promise<R>) =>
    async (...args: A) => {
      const id = activeTransactionId();
      if (id) updateTransaction(id, { stage: "signing" });
      const signed = await sign(...args);
      if (id) updateTransaction(id, { stage: "sending" });
      return signed;
    };
  return new Proxy(wallet, {
    get(target, property) {
      if (property === "signTransaction")
        return around(target.signTransaction.bind(target));
      if (property === "signAllTransactions")
        return around(target.signAllTransactions.bind(target));
      return Reflect.get(target, property, target);
    },
  });
}

/** Simulates before asking for a signature, so a rejected order fails with a
 * reason instead of a wallet prompt. An unreachable simulator never blocks. */
async function preflight(
  connection: Connection,
  payer: PublicKey,
  transaction: Transaction | VersionedTransaction,
  signers?: Signer[],
) {
  void signers; // Signatures are not verified in simulation.
  const failure = await simulationFailure(connection, payer, transaction);
  if (failure) throw failure;
}

/** The program's rejection of `transaction`, as an error carrying the logs,
 * or null when it would succeed or cannot be simulated right now. */
export async function simulationFailure(
  connection: Connection,
  payer: PublicKey,
  transaction: Transaction | VersionedTransaction,
): Promise<(Error & { logs: string[] }) | null> {
  let simulated: VersionedTransaction;
  try {
    if (transaction instanceof VersionedTransaction) simulated = transaction;
    else {
      const copy = new Transaction({
        feePayer: transaction.feePayer ?? payer,
        recentBlockhash:
          transaction.recentBlockhash ??
          (await connection.getLatestBlockhash("confirmed")).blockhash,
      }).add(...transaction.instructions);
      simulated = new VersionedTransaction(copy.compileMessage());
    }
  } catch {
    return null; // Anchor reports a malformed transaction itself.
  }
  let result;
  try {
    result = await connection.simulateTransaction(simulated, {
      sigVerify: false,
      replaceRecentBlockhash: true,
      commitment: "confirmed",
    });
  } catch {
    return null;
  }
  if (!result.value.err) return null;
  const error = new Error(
    `Simulation failed: ${JSON.stringify(result.value.err)}`,
  ) as Error & { logs: string[] };
  error.logs = result.value.logs ?? [];
  return error;
}

/** Keep Anchor's signing/confirmation flow, while tracking the actual broadcast. */
function buildProvider(connection: Connection, wallet: Wallet) {
  const options = { commitment: "confirmed", preflightCommitment: "confirmed" } as const;
  if (!INDEXER_ENABLED) return new AnchorProvider(connection, wallet, options);
  const heights = new Map<string, number>();
  let attempt: { signature: string; result: Promise<string> } | undefined;
  const tracked = new Proxy(connection, {
    get(target, property) {
      if (property === "getLatestBlockhash")
        return async (...args: Parameters<Connection["getLatestBlockhash"]>) => {
          const blockhash = await target.getLatestBlockhash(...args);
          heights.set(blockhash.blockhash, blockhash.lastValidBlockHeight);
          return blockhash;
        };
      if (property === "sendRawTransaction")
        return (...args: Parameters<Connection["sendRawTransaction"]>) => {
          const transaction = VersionedTransaction.deserialize(Uint8Array.from(args[0]));
          if (!transaction.signatures[0]?.some((byte) => byte !== 0))
            throw new Error("Wallet did not sign the transaction");
          const signature = utils.bytes.bs58.encode(transaction.signatures[0]);
          if (attempt) {
            if (attempt.signature !== signature)
              throw new Error("A different transaction is already being sent");
            return attempt.result;
          }
          rememberBroadcast(
            wallet.publicKey,
            signature,
            heights.get(transaction.message.recentBlockhash),
          );
          const result = target.sendRawTransaction(...args).then((returned) => {
            if (returned !== signature)
              throw new Error("RPC returned a different transaction signature");
            return returned;
          }).catch((error: unknown) => {
            if (error instanceof SendTransactionError && error.message.startsWith("Simulation failed.")) {
              forgetRejectedBroadcast(wallet.publicKey, signature);
              throw error;
            }
            // Avoid Anchor retrying an ambiguous TimeoutError as a new write.
            throw new Error("Transaction broadcast reply was unavailable", { cause: error });
          });
          attempt = { signature, result };
          return result;
        };
      const value = Reflect.get(target, property, target);
      return typeof value === "function" && property !== "constructor" ? value.bind(target) : value;
    },
  });
  const provider = new AnchorProvider(tracked, wallet, options);
  const send = provider.sendAndConfirm.bind(provider);
  provider.sendAndConfirm = (transaction, signers, opts) =>
    sendWithIndexedReceipt(wallet.publicKey, async () => {
      attempt = undefined;
      if (opts?.blockhash)
        heights.set(opts.blockhash.blockhash, opts.blockhash.lastValidBlockHeight);
      if (
        "recentBlockhash" in transaction &&
        transaction.recentBlockhash &&
        transaction.lastValidBlockHeight !== undefined
      ) {
        heights.set(transaction.recentBlockhash, transaction.lastValidBlockHeight);
      }
      try {
        return await send(transaction, signers, opts);
      } finally {
        attempt = undefined;
      }
    }, connection);
  // Keep the same receipt protection if a caller uses Anchor's batch API.
  provider.sendAll = async (transactions, opts) => {
    const signatures = [];
    for (const transaction of transactions)
      signatures.push(await provider.sendAndConfirm(
        transaction.tx,
        transaction.signers,
        opts,
      ));
    return signatures;
  };
  return provider;
}
