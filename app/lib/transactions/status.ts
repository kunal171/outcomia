/** The transaction in progress, shared by every send in the app so one status
 * panel can follow it: checking → approving in the wallet → sending →
 * confirmed, or failed with a plain reason. */
import { FriendlyError, type ExplainedError } from "./errors";

export type TransactionStage =
  "checking" | "signing" | "sending" | "confirmed" | "failed";

export interface TransactionStatus {
  id: number;
  stage: TransactionStage;
  signature?: string;
  error?: ExplainedError;
}

let current: TransactionStatus | null = null;
let next = 1;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((listener) => listener());

export function subscribeTransactions(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}
export const currentTransaction = () => current;

export function beginTransaction() {
  current = { id: next++, stage: "checking" };
  emit();
  return current.id;
}

/** Moves the active transaction on. Updates for an older one are ignored, so
 * a late reply never overwrites the transaction after it. */
export function updateTransaction(
  id: number,
  change: Partial<Omit<TransactionStatus, "id">>,
) {
  if (!current || current.id !== id) return;
  current = { ...current, ...change };
  emit();
}

/** The id of the transaction being signed right now, if any. */
export const activeTransactionId = () =>
  current && current.stage !== "confirmed" && current.stage !== "failed"
    ? current.id
    : null;

export function dismissTransaction(id: number) {
  if (current?.id !== id) return;
  current = null;
  emit();
}

/** Shows a failure found before anything was sent (for example, an order
 * the wallet cannot fund), so it reads the same as a rejected transaction. */
export function showFailure(error: ExplainedError) {
  const id = beginTransaction();
  updateTransaction(id, { stage: "failed", error });
}

/** Opens the panel with a failure found before sending and returns the error
 * to throw, so callers' own error lines show the same plain sentence. */
export function failEarly(explained: ExplainedError) {
  showFailure(explained);
  return new FriendlyError(explained);
}
