"use client";
import { useEffect, useState } from "react";
import { useAnchorWallet } from "@solana/wallet-adapter-react";
import type { PublicKey } from "@solana/web3.js";
import { useI18n } from "./preferences-provider";
import { transactionExplorerUrl } from "../lib/outcomia";
import { trackEvent } from "../lib/analytics";
import { TEST_USDC_MINT, TEST_USDC_SYMBOL } from "../lib/collateral-display";

/** One rate-limited claim of valueless outcomia-tUSDC for the demo markets.
 * Renders only for that mint; the server faucet mints to the wallet's token
 * account, and the user then deposits it with the controls beside it. */
export function TestUsdcFaucet({
  mint,
  onClaimed,
  note = "Valueless devnet test collateral. Claim, then deposit below.",
}: {
  mint: PublicKey;
  onClaimed?: () => void;
  /** What to do after claiming, where it differs from depositing below. */
  note?: string;
}) {
  const { t } = useI18n(),
    wallet = useAnchorWallet(),
    [pending, setPending] = useState(false),
    [error, setError] = useState<string | null>(null),
    [signature, setSignature] = useState<string | null>(null),
    [enabled, setEnabled] = useState<boolean | null>(null);
  const isTestMint = mint.toBase58() === TEST_USDC_MINT;
  // A deployment without the faucet's keys or durable rate limiting reports
  // enabled:false; hide the offer instead of a button that always fails.
  useEffect(() => {
    if (!isTestMint) return;
    let dead = false;
    fetch("/api/faucet", { cache: "no-store" })
      .then((r) => r.json() as Promise<{ enabled?: boolean }>)
      .then((body) => !dead && setEnabled(body.enabled === true))
      .catch(() => !dead && setEnabled(false));
    return () => {
      dead = true;
    };
  }, [isTestMint]);
  if (!isTestMint || !enabled) return null;

  async function claim() {
    if (!wallet) return;
    setPending(true);
    setError(null);
    try {
      const response = await fetch("/api/faucet", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          wallet: wallet.publicKey.toBase58(),
          asset: "test-usdc",
        }),
      });
      const body = (await response.json()) as {
        signature?: string;
        error?: string;
        retryAfter?: number;
      };
      if (!response.ok || !body.signature)
        throw new Error(
          response.status === 429
            ? t("You already claimed recently. Try again in {minutes} min.", {
                minutes: Math.ceil((body.retryAfter ?? 3600) / 60),
              })
            : (body.error ?? t("The faucet could not complete this claim")),
        );
      setSignature(body.signature);
      trackEvent("faucet_claimed", { network: "solana" });
      onClaimed?.();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="test-usdc-faucet">
      <div>
        <strong>{t("Get 1,000 {symbol}", { symbol: TEST_USDC_SYMBOL })}</strong>
        <span>{t(note)}</span>
      </div>
      <button
        type="button"
        className="market-open-link"
        disabled={!wallet || pending}
        onClick={() => void claim()}
      >
        {pending ? t("Minting…") : t("Claim test tokens")}
      </button>
      {signature && (
        <p role="status">
          {t("Test assets minted.")}{" "}
          <a
            href={transactionExplorerUrl(signature)}
            target="_blank"
            rel="noreferrer"
          >
            {t("View transaction ↗")}
          </a>
        </p>
      )}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
