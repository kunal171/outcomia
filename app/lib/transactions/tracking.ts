/** Analytics for the transaction status: one GA event per stage change. Only
 * instruction names and failure categories leave the page, never messages,
 * logs or signatures. */
import type { Transaction, VersionedTransaction } from "@solana/web3.js";
import { trackEvent } from "../analytics";
import outcomiaIdl from "../../idl/outcomia.json";
import type { ExplainedError } from "./errors";
import type { TransactionStage, TransactionStatus } from "./status";

/** Used when no Outcomia instruction is found, for example before a transaction is built. */
export const UNKNOWN_KIND = "unknown";

type InstructionSpec = { name: string; discriminator: number[] };
const specs =
  (outcomiaIdl as { instructions?: InstructionSpec[] }).instructions ?? [];
const KIND_BY_DISCRIMINATOR = new Map(
  specs.map((spec) => [spec.discriminator.join(","), spec.name] as const),
);

/** The Outcomia instruction a transaction contains, from its 8-byte discriminator. */
export function transactionKind(
  transaction: Transaction | VersionedTransaction,
): string {
  try {
    const instructions: readonly { readonly data: Uint8Array }[] =
      "message" in transaction
        ? transaction.message.compiledInstructions
        : transaction.instructions;
    for (const { data } of instructions) {
      const name = KIND_BY_DISCRIMINATOR.get(
        Array.from(data.subarray(0, 8)).join(","),
      );
      if (name) return name;
    }
  } catch (error) {
    // Analytics must never change how a transaction is sent.
    if (process.env.NODE_ENV === "development")
      console.warn("Could not read the transaction kind.", error);
  }
  return UNKNOWN_KIND;
}

/** The program's error name when it rejected the transaction; otherwise the
 * stage the transaction stopped at, such as "signing_failed". */
function failureCode(
  stage: TransactionStage,
  error: ExplainedError | undefined,
): string {
  return error?.code ?? `${stage}_failed`;
}

/** Sends the event for a stage change, if it has one. `before` and `after`
 * are the status either side of the change. */
export function trackTransactionChange(
  before: TransactionStatus,
  after: TransactionStatus,
): void {
  if (before.stage === after.stage) return;
  const kind = after.kind ?? UNKNOWN_KIND;
  if (after.stage === "sending") trackEvent("transaction_submitted", { kind });
  else if (after.stage === "confirmed")
    trackEvent("transaction_confirmed", { kind });
  else if (after.stage === "failed")
    trackEvent("transaction_failed", {
      kind,
      error_code: failureCode(before.stage, after.error),
    });
}
