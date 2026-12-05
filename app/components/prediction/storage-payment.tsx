"use client";
import { useI18n } from "../preferences-provider";
import {
  STORAGE_TOP_UP_ENABLED,
  TURBO_CREDITS_URL,
  type StorageQuote,
} from "../../lib/arweave-rules";

/** Turbo credits are 10^12 winc; SOL is 10^9 lamports. */
const amount = (value: string, decimals: number) => {
  const units = BigInt(value);
  const scale = BigInt(10) ** BigInt(decimals);
  const fraction = (units % scale).toString().padStart(decimals, "0");
  return `${units / scale}.${fraction.slice(0, 6)}`;
};

/** Shown when an upload is past Turbo's free allowance: what it costs and how
 * it will be paid. Nothing is signed until the user approves. */
export function StoragePayment({
  quote,
  canSignTransactions,
  busy,
  onApprove,
  onCancel,
}: {
  quote: StorageQuote;
  canSignTransactions: boolean;
  busy: boolean;
  onApprove: () => void;
  onCancel: () => void;
}) {
  const { t } = useI18n();
  const cost = amount(quote.costWinc, 12),
    balance = amount(quote.balanceWinc, 12);
  const topUp = quote.topUpLamports;
  const canTopUp = STORAGE_TOP_UP_ENABLED && canSignTransactions;
  return (
    <div className="access-card storage-payment" role="alert">
      <p>
        {t(
          "Turbo's free upload allowance is used up for this wallet, so this upload is paid by you.",
        )}
      </p>
      <p>
        {t("Cost: {cost} Turbo credits. Your balance: {balance}.", {
          cost,
          balance,
        })}
      </p>
      {topUp === null ? (
        <button type="button" disabled={busy} onClick={onApprove}>
          {t("Pay with Turbo credits")}
        </button>
      ) : canTopUp ? (
        <>
          <p>
            {t(
              "Your wallet sends {sol} SOL to Turbo on Solana mainnet for credits, then the upload continues.",
              { sol: amount(topUp, 9) },
            )}
          </p>
          <button type="button" disabled={busy} onClick={onApprove}>
            {t("Pay {sol} SOL and upload", { sol: amount(topUp, 9) })}
          </button>
        </>
      ) : (
        <>
          <p>
            {t(
              "Buy Turbo credits for this wallet, then check again. This app does not send SOL for storage here.",
            )}{" "}
            <a href={TURBO_CREDITS_URL} target="_blank" rel="noreferrer">
              turbo.ar.io ↗
            </a>
          </p>
          <button type="button" disabled={busy} onClick={onApprove}>
            {t("Check again")}
          </button>
        </>
      )}{" "}
      <button
        type="button"
        className="admin-action-button"
        disabled={busy}
        onClick={onCancel}
      >
        {t("Cancel")}
      </button>
    </div>
  );
}
