/** Keeps a finished transaction on screen while its exit animation plays. The
 * status panel shows the last transaction while it leaves, then drops it. */

/** `shown` is the transaction on screen (null when none), and `leaving` says
 * whether it is animating out. */
export type Presence<T> = { shown: T | null; leaving: boolean };

/** The presence once the store reports `current` (null when no transaction is
 * active). A new transaction replaces a leaving one at once, with no exit. */
export function nextPresence<T extends { id: number }>(
  prev: Presence<T>,
  current: T | null,
): Presence<T> {
  if (current !== null) return { shown: current, leaving: false };
  if (prev.shown === null) return { shown: null, leaving: false };
  if (prev.leaving) return prev;
  return { shown: prev.shown, leaving: true };
}

/** Called once the exit has played: drops the transaction, but only while it is
 * leaving. Otherwise returns `prev` unchanged. */
export function finishLeave<T>(prev: Presence<T>): Presence<T> {
  return prev.leaving ? { shown: null, leaving: false } : prev;
}
