"use client";
/** One status panel for every transaction: it opens before the wallet does
 * and follows checking → approve in wallet → sending → confirmed. A failure
 * shows one plain sentence; the raw error stays folded away for support. */
import { useEffect, useState, useSyncExternalStore } from "react";
import { transactionExplorerUrl } from "../lib/outcomia";
import {
  finishLeave,
  nextPresence,
  type Presence,
} from "../lib/transactions/presence";
import {
  currentTransaction,
  dismissTransaction,
  subscribeTransactions,
  type TransactionStage,
  type TransactionStatus,
} from "../lib/transactions/status";
import { useI18n } from "./preferences-provider";
import { TxMascot } from "./tx-mascots";

const STEPS: { stage: TransactionStage; label: string }[] = [
  { stage: "checking", label: "Checking" },
  { stage: "signing", label: "Approve in wallet" },
  { stage: "sending", label: "Sending" },
  { stage: "confirmed", label: "Confirmed" },
];
/** What the mascot says at each stage. */
const SAYINGS: Record<TransactionStage, string> = {
  checking: "Checking everything before your wallet opens…",
  signing: "Your turn: approve it in your wallet.",
  sending: "Sending it to Solana…",
  confirmed: "Done! It's on chain.",
  failed: "Oops, that didn't go through.",
};
const ORDER: Record<TransactionStage, number> = {
  checking: 0,
  signing: 1,
  sending: 2,
  confirmed: 3,
  failed: -1,
};

/** How long a leaving panel waits for its exit animation (--dur-fast, 120ms)
 * before it drops anyway. */
const EXIT_FALLBACK_MS = 200;
const HIDDEN: Presence<TransactionStatus> = { shown: null, leaving: false };

export function TransactionStatusPanel() {
  const { t } = useI18n();
  const current = useSyncExternalStore(
    subscribeTransactions,
    currentTransaction,
    () => null,
  );
  // Presence follows the store. It is re-derived during render, when the store
  // hands back a different transaction, so the first render already shows it.
  const [seen, setSeen] = useState(current);
  const [presence, setPresence] = useState(() =>
    nextPresence(HIDDEN, current),
  );
  if (seen !== current) {
    setSeen(current);
    setPresence((prev) => nextPresence(prev, current));
  }
  const { shown: tx, leaving } = presence;
  // Confirmations close by themselves; failures wait to be read. This follows
  // the live store value, never the copy that is leaving.
  useEffect(() => {
    if (current?.stage !== "confirmed") return;
    const timer = setTimeout(() => dismissTransaction(current.id), 6000);
    return () => clearTimeout(timer);
  }, [current?.id, current?.stage]);
  // Reduced motion has no exit animation, so the panel drops at once. Otherwise
  // onAnimationEnd ends the leave; this timer covers an exit that never fires.
  useEffect(() => {
    if (!leaving) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setPresence((prev) => finishLeave(prev));
      return;
    }
    const timer = setTimeout(
      () => setPresence((prev) => finishLeave(prev)),
      EXIT_FALLBACK_MS,
    );
    return () => clearTimeout(timer);
  }, [leaving]);
  if (!tx) return null;

  const failed = tx.stage === "failed";
  // A failure marks the step it stopped at.
  const reached = failed ? -1 : ORDER[tx.stage];
  const title = failed
    ? t("Transaction failed")
    : tx.stage === "confirmed"
      ? t("Transaction confirmed")
      : t("Transaction in progress");
  return (
    <div
      className="txs"
      data-stage={tx.stage}
      data-state={leaving ? "closing" : undefined}
      role={failed ? "alert" : "status"}
      aria-live="polite"
      aria-hidden={leaving || undefined}
      inert={leaving}
      onAnimationEnd={(event) => {
        // Children animate too, and the entry (txs-in) ends here: only the
        // root's own exit ends the leave.
        if (
          leaving &&
          event.target === event.currentTarget &&
          event.animationName === "txs-out"
        ) {
          setPresence((prev) => finishLeave(prev));
        }
      }}
    >
      <div className="txs-head">
        <TxMascot index={tx.mascot} stage={tx.stage} />
        <div className="txs-title">
          <strong>{title}</strong>
          <span className="txs-say">{t(SAYINGS[tx.stage])}</span>
        </div>
        {(failed || tx.stage === "confirmed") && (
          <button
            type="button"
            className="txs-close"
            aria-label={t("Dismiss")}
            onClick={() => dismissTransaction(tx.id)}
          >
            ×
          </button>
        )}
      </div>
      {!failed && (
        <ol className="txs-steps">
          {STEPS.map((step, i) => (
            <li
              key={step.stage}
              data-state={
                i < reached || tx.stage === "confirmed"
                  ? "done"
                  : i === reached
                    ? "active"
                    : "todo"
              }
            >
              <span className="txs-dot" aria-hidden="true" />
              {t(step.label)}
            </li>
          ))}
        </ol>
      )}
      {tx.stage === "signing" && (
        <p className="txs-hint">{t("Check your wallet to approve.")}</p>
      )}
      {failed && tx.error && (
        <>
          <p className="txs-error">{t(tx.error.message)}</p>
          <details className="txs-details">
            <summary>{t("Technical details")}</summary>
            <pre>{tx.error.detail}</pre>
          </details>
        </>
      )}
      {tx.stage === "confirmed" && tx.signature && (
        <a
          className="txs-link"
          href={transactionExplorerUrl(tx.signature)}
          target="_blank"
          rel="noreferrer"
        >
          {t("View transaction ↗")}
        </a>
      )}
    </div>
  );
}
