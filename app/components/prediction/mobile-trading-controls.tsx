"use client";

import Link from "next/link";
import { useI18n } from "../preferences-provider";
import type { useMobileTrading } from "./use-mobile-trading";

export function MobileTradingControls({
  mint,
  trading,
  pending,
  showSessionNotice,
}: {
  mint: string;
  trading: ReturnType<typeof useMobileTrading>;
  pending: boolean;
  showSessionNotice: boolean;
}) {
  const { t } = useI18n();
  const { wallet, signer, busy, problem, endSession } = trading;
  if (!wallet) return null;
  const active = !!wallet.session && wallet.sessionExpiresAt > wallet.chainTime;
  return (
    <div className="prediction-funding">
      {signer && <p>{t("Mobile trading is active on this device.")}</p>}
      {showSessionNotice && !signer && (
        <p>{t("Your passkey approves up to 10 minutes of mobile trading.")}</p>
      )}
      {active && !signer && (
        <p>
          {t(
            "A trading session is active elsewhere or this page was reloaded.",
          )}
        </p>
      )}
      {active && (
        <button type="button" className="text-button"
          disabled={pending || busy || wallet.pending}
          onClick={() => void endSession()}>
          {t("End trading session")}
        </button>
      )}
      {(wallet.pending || busy) && (
        <p role="status">
          {t("Waiting for passkey approval and Solana confirmation…")}
        </p>
      )}
      {problem && <p role="alert">{t(problem)}</p>}
      <p>
        <Link href={`/wallet/access?mint=${mint}`}>{t("Manage mobile wallet funds →")}</Link>
      </p>
    </div>
  );
}

export function MobileTradingRecovery({
  trading,
}: {
  trading: ReturnType<typeof useMobileTrading>;
}) {
  const { t } = useI18n();
  const { profile, wallet, failure, retry } = trading;
  if (failure === "signed-out")
    return (
      <Link className="ui-btn" href="/sign-in/passkey">
        {t("Continue with a passkey")}
      </Link>
    );
  if (profile && !wallet && !failure)
    return <p role="status">{t("Checking wallet…")}</p>;
  return (
    <div className="prediction-funding">
      <p role="status">
        {!profile || wallet?.hybrid
          ? t("This market or wallet doesn’t support passkey trading.")
          : wallet && !wallet.sponsorEnabled
            ? t("Trading sponsorship is unavailable.")
            : t("Couldn’t verify your mobile wallet. Retry or check Wallet access.")}
      </p>
      {profile && (
        <button type="button" className="text-button" onClick={retry}>
          {t("Refresh")}
        </button>
      )}
      <p><Link href="/wallet/access">{t("Wallet access")}</Link></p>
    </div>
  );
}
