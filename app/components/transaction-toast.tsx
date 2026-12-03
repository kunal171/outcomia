"use client";
import { useEffect, useState } from "react";
import { transactionExplorerUrl } from "../lib/outcomia";
import { useI18n } from "./preferences-provider";

/** How long a dismissed toast waits for its exit animation (--dur-fast, 120ms)
 * before it drops anyway. */
const EXIT_FALLBACK_MS = 200;

/**
 * A short-lived "Transaction confirmed" toast with an explorer link, shown
 * once per new signature and dismissed after a few seconds (or by hand),
 * instead of a permanent confirmation line on the page.
 */
export function TransactionToast({ signature }: { signature: string | null }) {
  const { t } = useI18n();
  const [shown, setShown] = useState<string | null>(null);
  const [closing, setClosing] = useState(false);
  useEffect(() => {
    // A new submission clears the signature: hide the previous toast at once
    // so it is never mistaken for the confirmation of the next transaction.
    if (!signature) {
      setShown(null);
      setClosing(false);
      return;
    }
    setShown(signature);
    setClosing(false);
    const timer = setTimeout(() => setClosing(true), 7000);
    return () => clearTimeout(timer);
  }, [signature]);
  // Dismissed by hand or by the timer, the toast animates out first. Reduced
  // motion drops it at once; the timer covers an exit that never fires.
  useEffect(() => {
    if (!closing) return;
    const drop = () => {
      setShown(null);
      setClosing(false);
    };
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      drop();
      return;
    }
    const timer = setTimeout(drop, EXIT_FALLBACK_MS);
    return () => clearTimeout(timer);
  }, [closing]);
  if (!shown) return null;
  return (
    <div
      className="tx-toast"
      role="status"
      aria-live="polite"
      data-state={closing ? "closing" : undefined}
      aria-hidden={closing || undefined}
      inert={closing}
      onAnimationEnd={(event) => {
        if (
          closing &&
          event.target === event.currentTarget &&
          event.animationName === "tx-toast-out"
        ) {
          setShown(null);
          setClosing(false);
        }
      }}
    >
      <span className="tx-toast-icon" aria-hidden="true">
        ✓
      </span>
      <div>
        <strong>{t("Transaction confirmed")}</strong>
        <a
          href={transactionExplorerUrl(shown)}
          target="_blank"
          rel="noreferrer"
        >
          {t("View transaction ↗")}
        </a>
      </div>
      <button
        type="button"
        className="tx-toast-close"
        aria-label={t("Dismiss")}
        onClick={() => setClosing(true)}
      >
        ×
      </button>
    </div>
  );
}
