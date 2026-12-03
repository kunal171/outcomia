/** The transaction in progress, shared by every send in the app so one status
 * panel can follow it: checking → approving in the wallet → sending →
 * confirmed, or failed with a plain reason. */
import { FriendlyError, type ExplainedError } from "./errors";
import { trackTransactionChange } from "./tracking";

export type TransactionStage =
  "checking" | "signing" | "sending" | "confirmed" | "failed";

export interface TransactionStatus {
  id: number;
  stage: TransactionStage;
  signature?: string;
  error?: ExplainedError;
  /** Which mascot keeps the trader company, picked per transaction. */
  mascot: number;
  /** The Outcomia instruction being sent, for analytics only. */
  kind?: string;
}

/** How many mascots exist; components/tx-mascots.tsx draws them. */
export const MASCOT_COUNT = 5;

/** A random mascot, never the same one twice in a row. */
export function pickMascot(previous: number | null, random = Math.random) {
  const choices = Array.from({ length: MASCOT_COUNT }, (_, i) => i).filter(
    (i) => i !== previous,
  );
  return choices[Math.floor(random() * choices.length) % choices.length];
}
let lastMascot: number | null = null;

let current: TransactionStatus | null = null;
let next = 1;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((listener) => listener());

export function subscribeTransactions(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}
export const currentTransaction = () => current;

export function beginTransaction(kind?: string) {
  lastMascot = pickMascot(lastMascot);
  current = { id: next++, stage: "checking", mascot: lastMascot, kind };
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
  const before = current;
  current = { ...current, ...change };
  emit();
  trackTransactionChange(before, current);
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
