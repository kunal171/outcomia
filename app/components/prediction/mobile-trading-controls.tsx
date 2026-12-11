"use client";

import Link from "next/link";
import { useI18n } from "../preferences-provider";
import type { useMobileTrading } from "./use-mobile-trading";

export function MobileTradingControls({
  trading,
  pending,
}: {
  trading: ReturnType<typeof useMobileTrading>;
  pending: boolean;
}) {
  const { t } = useI18n();
  const { wallet, signer, busy, problem, changeSession } = trading;
  if (!wallet) return null;
  const active = !!wallet.session && wallet.sessionExpiresAt > wallet.chainTime;
  return (
    <div className="prediction-funding">
      {signer && <p>{t("Mobile trading is active on this device.")}</p>}
      {active && !signer && (
        <p>
          {t(
            "A trading session is active elsewhere or this page was reloaded.",
          )}
        </p>
      )}
      <button
        type="button"
        className="admin-action-button"
        disabled={pending || busy || wallet.pending}
        onClick={() => void changeSession(!!signer)}
      >
        {signer
          ? t("End trading session")
          : t("Enable mobile trading for 9 minutes")}
      </button>
      {active && !signer && (
        <button
          type="button"
          className="text-button"
          disabled={pending || busy || wallet.pending}
          onClick={() => void changeSession(true)}
        >
          {t("End existing session")}
        </button>
      )}
      {(wallet.pending || busy) && (
        <p role="status">
          {t("Waiting for passkey approval and Solana confirmation…")}
        </p>
      )}
      {problem && <p role="alert">{t(problem)}</p>}
      <p>
        <Link href="/wallet/access">{t("Manage mobile wallet funds →")}</Link>
      </p>
    </div>
  );
}
