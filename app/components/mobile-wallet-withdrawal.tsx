"use client";

import { BN } from "@anchor-lang/core";
import { useConnection } from "@solana/wallet-adapter-react";
import type { PublicKey } from "@solana/web3.js";
import { useState } from "react";
import { mobileSymbol } from "../lib/collateral-display";
import {
  formatAtomicAmount,
  parseTokenAmount,
  transactionExplorerUrl,
} from "../lib/outcomia";
import type { TradingCollateral } from "../lib/smart-wallet/collateral";
import { waitForMobileApproval } from "../lib/smart-wallet/approval";
import {
  withdrawalRecipient,
  withdrawMobileCollateral,
  type WithdrawalRequest,
  type WithdrawalSource,
} from "../lib/smart-wallet/withdrawal";

type Props = {
  authority: PublicKey;
  balance: TradingCollateral;
  decimals: number;
  disabled: boolean;
  onWorking: (working: boolean) => void;
  onChanged: () => void;
};

const sourceLabels: Record<WithdrawalSource, string> = {
  wallet: "Mobile wallet balance",
  trading: "Available trading balance",
};

export function MobileWalletWithdrawal({
  authority,
  balance,
  decimals,
  disabled,
  onWorking,
  onChanged,
}: Props) {
  const { connection } = useConnection();
  const [source, setSource] = useState<WithdrawalSource>(
    balance.walletAtoms === "0" && balance.freeAtoms !== "0"
      ? "trading"
      : "wallet",
  );
  const [recipient, setRecipient] = useState("");
  const [amount, setAmount] = useState("");
  const [review, setReview] = useState<WithdrawalRequest>();
  const [submitted, setSubmitted] = useState<string>();
  const [finalized, setFinalized] = useState(false);
  const [working, setWorking] = useState(false);
  const [issue, setIssue] = useState<string>();

  const available = new BN(
    source === "wallet" ? balance.walletAtoms : balance.freeAtoms,
  );

  function prepare() {
    setIssue(undefined);
    setSubmitted(undefined);
    setFinalized(false);
    try {
      const destination = withdrawalRecipient(recipient);
      const atoms = parseTokenAmount(amount, decimals, "Amount");
      if (atoms.lten(0) || atoms.gt(available))
        throw new Error("Enter an amount within the available balance.");
      setReview({
        mint: balance.mint,
        source,
        recipient: destination.toBase58(),
        amountAtoms: atoms.toString(10),
      });
    } catch (cause) {
      setIssue(
        cause instanceof Error
          ? cause.message
          : "Check your withdrawal details.",
      );
    }
  }

  async function confirm() {
    if (!review || disabled || working) return;
    setWorking(true);
    onWorking(true);
    setIssue(undefined);
    try {
      const result = await withdrawMobileCollateral(authority, review);
      setSubmitted(result.signature);
      setReview(undefined);
      await waitForMobileApproval(connection, result.signature);
      setFinalized(true);
      setAmount("");
    } catch (cause) {
      setIssue(
        cause instanceof Error
          ? cause.message
          : "Couldn’t complete the withdrawal.",
      );
    } finally {
      setWorking(false);
      onWorking(false);
      onChanged();
    }
  }

  return (
    <details className="mobile-wallet-funding">
      <summary>Withdraw {mobileSymbol(balance.mint)}</summary>
      {review ? (
        <div>
          <p>
            {formatAtomicAmount(new BN(review.amountAtoms), decimals)}{" "}
            {mobileSymbol(review.mint)} from {sourceLabels[review.source].toLowerCase()}
          </p>
          <p>
            Solana recipient <code>{review.recipient}</code>
          </p>
          <button
            type="button"
            className="admin-action-button"
            disabled={disabled || working}
            onClick={() => void confirm()}
          >
            Approve withdrawal with passkey
          </button>
          <button
            type="button"
            className="text-button"
            disabled={working}
            onClick={() => setReview(undefined)}
          >
            Edit withdrawal
          </button>
        </div>
      ) : (
        <form
          className="mobile-wallet-funding-form"
          onSubmit={(event) => {
            event.preventDefault();
            if (!disabled && !working) prepare();
          }}
        >
          <label>
            Withdraw from
            <select
              value={source}
              disabled={disabled || working}
              onChange={(event) =>
                setSource(
                  event.target.value === "trading" ? "trading" : "wallet",
                )
              }
            >
              <option value="wallet">{sourceLabels.wallet}</option>
              <option value="trading">{sourceLabels.trading}</option>
            </select>
          </label>
          <p>
            Available {formatAtomicAmount(available, decimals)}{" "}
            {mobileSymbol(balance.mint)}
          </p>
          <label>
            Recipient Solana wallet address
            <input
              value={recipient}
              disabled={disabled || working}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              onChange={(event) => setRecipient(event.target.value)}
            />
          </label>
          <label>
            Withdrawal amount
            <input
              value={amount}
              inputMode="decimal"
              autoComplete="off"
              disabled={disabled || working}
              onChange={(event) => setAmount(event.target.value)}
            />
          </label>
          <button
            className="admin-action-button"
            type="submit"
            disabled={
              disabled ||
              working ||
              available.isZero() ||
              !amount.trim() ||
              !recipient.trim()
            }
          >
            Review withdrawal
          </button>
        </form>
      )}
      {working && (
        <p role="status">
          {submitted
            ? "Waiting for Solana finality…"
            : "Confirm with your passkey."}
        </p>
      )}
      {issue && <p role="alert">{issue}</p>}
      {submitted && (
        <p role="status">
          {finalized ? "Withdrawal finalized. " : ""}
          <a
            href={transactionExplorerUrl(submitted)}
            target="_blank"
            rel="noreferrer"
          >
            View withdrawal transaction
          </a>
        </p>
      )}
    </details>
  );
}
