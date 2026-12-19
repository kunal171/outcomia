"use client";

import { useEffect, useState } from "react";
import { PublicKey } from "@solana/web3.js";
import { useConnection } from "@solana/wallet-adapter-react";
import {
  getOutcomiaAccounts,
  getOutcomiaReadProgram,
  formatAtomicAmount,
  transactionExplorerUrl,
} from "../../lib/outcomia";
import {
  derivePredictionPositionPda,
  type PredictionPositionAccount,
  type PredictionMarketAccount,
} from "../../lib/prediction";
import { useI18n } from "../preferences-provider";
import { redeemablePayout } from "../../lib/claims";
import { waitForMobileApproval } from "../../lib/smart-wallet/approval";
import { redeemMobileBinaryPosition } from "../../lib/smart-wallet/redemption";
import type { MobileTrading } from "../../lib/smart-wallet/trading";
import { PREDICTION_RESOLUTION_ENABLED } from "../../lib/shared";
import Link from "next/link";

export function MobilePositionSummary({
  market,
  wallet,
  terms,
  decimals,
  symbol,
  refresh,
  busy,
  onWorking,
  onClaimed,
}: {
  market: string;
  wallet: MobileTrading;
  terms?: PredictionMarketAccount;
  decimals: number;
  symbol: string;
  refresh: number;
  busy: boolean;
  onWorking: (working: boolean) => void;
  onClaimed: () => void;
}) {
  const { t } = useI18n();
  const { connection } = useConnection();
  const { authority } = wallet;
  const [working, setWorking] = useState(false);
  const [submitted, setSubmitted] = useState<string>();
  const [finalized, setFinalized] = useState(false);
  const [issue, setIssue] = useState<string>();
  const [position, setPosition] = useState<
    PredictionPositionAccount | null | undefined
  >();
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const marketKey = new PublicKey(market);
    const owner = new PublicKey(authority);
    const pda = derivePredictionPositionPda(marketKey, owner);
    void getOutcomiaAccounts(getOutcomiaReadProgram(connection))
      .predictionPosition.fetchNullable(pda)
      .then((latest) => {
        if (
          latest &&
          (!latest.market.equals(marketKey) || !latest.owner.equals(owner))
        ) {
          throw new Error("Unexpected position account");
        }
        if (!cancelled) {
          setPosition(latest);
          setFailed(false);
        }
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [authority, connection, market, refresh]);

  const payout =
    terms && position ? redeemablePayout(terms, position) : undefined;
  const locked =
    position && (!position.yesLocked.isZero() || !position.noLocked.isZero());
  const resolved = terms && "resolved" in terms.status;
  const claimable =
    PREDICTION_RESOLUTION_ENABLED &&
    wallet.collateralSponsorEnabled &&
    !wallet.hybrid &&
    !failed &&
    payout?.gtn(0);

  async function claim() {
    if (!terms || !position || !claimable || busy || working || wallet.pending)
      return;
    setIssue(undefined);
    setSubmitted(undefined);
    setFinalized(false);
    setWorking(true);
    onWorking(true);
    try {
      const result = await redeemMobileBinaryPosition(
        getOutcomiaReadProgram(connection),
        wallet,
        {
          market: new PublicKey(market),
          mint: terms.collateralMint,
          vault: terms.collateralVault,
          yes: position.yesFree,
          no: position.noFree,
        },
      );
      setSubmitted(result.signature);
      await waitForMobileApproval(connection, result.signature);
      setFinalized(true);
    } catch (cause) {
      setIssue(
        cause instanceof Error ? cause.message : "Couldn’t claim this payout.",
      );
    } finally {
      onClaimed();
      setWorking(false);
      onWorking(false);
    }
  }

  return (
    <section className="access-card" aria-label={t("Mobile wallet contracts")}>
      <h2>{t("Mobile wallet contracts")}</h2>
      {failed ? (
        <p role="alert">{t("Couldn’t load your mobile position.")}</p>
      ) : position === undefined ? (
        <p role="status">{t("Loading position…")}</p>
      ) : (
        <dl className="prediction-order-estimate">
          <div>
            <dt>{t("YES available")}</dt>
            <dd>{position?.yesFree.toString() ?? "0"}</dd>
          </div>
          <div>
            <dt>{t("NO available")}</dt>
            <dd>{position?.noFree.toString() ?? "0"}</dd>
          </div>
        </dl>
      )}
      {resolved && locked && (
        <p>
          {t(
            "Cancel your open orders to release locked contracts before claiming them.",
          )}
        </p>
      )}
      {claimable && payout && (
        <button
          type="button"
          className="admin-action-button"
          disabled={busy || working || wallet.pending}
          onClick={() => void claim()}
        >
          {t("Claim {value0} to trading balance", {
            value0: `${formatAtomicAmount(payout, decimals)} ${symbol}`,
          })}
        </button>
      )}
      {working && (
        <p role="status">
          {t(
            submitted
              ? "Waiting for Solana finality…"
              : "Confirm with your passkey.",
          )}
        </p>
      )}
      {issue && <p role="alert">{t(issue)}</p>}
      {submitted && (
        <p role="status">
          {finalized && t("Payout added to your trading balance. ")}
          <a
            href={transactionExplorerUrl(submitted)}
            target="_blank"
            rel="noreferrer"
          >
            {t("View claim transaction ↗")}
          </a>
          {finalized && (
            <>
              {" "}
              · <Link href={terms ? `/wallet/access?mint=${terms.collateralMint.toBase58()}` : "/wallet/access"}>{t("Wallet access")}</Link>
            </>
          )}
        </p>
      )}
    </section>
  );
}
