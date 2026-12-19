"use client";

import { BN } from "@anchor-lang/core";
import type { PublicKey } from "@solana/web3.js";
import { MobileWalletWithdrawal } from "./mobile-wallet-withdrawal";
import { useEffect, useState } from "react";
import { useConnection } from "@solana/wallet-adapter-react";
import { mobileSymbol, type MobileMint } from "../lib/collateral-display";
import { getOutcomiaReadProgram, formatAtomicAmount, parseTokenAmount } from "../lib/outcomia";
import { moveTradingCollateral, readTradingCollateral, type TradingCollateral } from "../lib/smart-wallet/collateral";

export function MobileWalletCollateral({
  mint, authority, decimals, walletRevision, refreshWallet,
}: { mint: MobileMint; authority: PublicKey; decimals: number; walletRevision: number; refreshWallet: () => void }) {
  const { connection } = useConnection();
  const [balance, setBalance] = useState<TradingCollateral>();
  const [amount, setAmount] = useState("");
  const [revision, setRevision] = useState(0);
  const [submittedNonce, setSubmittedNonce] = useState<string>();
  const [working, setWorking] = useState(false);
  const [withdrawing, setWithdrawing] = useState(false);
  const [issue, setIssue] = useState<string>();
  const [readFailed, setReadFailed] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let observedPending = submittedNonce !== undefined;
    async function load() {
      try {
        const latest = await readTradingCollateral(mint, controller.signal);
        if (controller.signal.aborted) return;
        setReadFailed(false);
        setBalance(latest);
        if (latest.pending) {
          observedPending = true;
          setIssue(undefined);
          timer = setTimeout(() => void load(), 4_000);
        } else if (observedPending) {
          if (submittedNonce === latest.nonce) {
            setIssue("The collateral update did not finalize. You can try again.");
          } else if (submittedNonce !== undefined) {
            setAmount("");
          }
          setSubmittedNonce(undefined);
          refreshWallet();
        }
      } catch {
        if (controller.signal.aborted) return;
        setReadFailed(true);
        if (observedPending) timer = setTimeout(() => void load(), 4_000);
      }
    }
    void load();
    return () => { controller.abort(); if (timer) clearTimeout(timer); };
  }, [mint, submittedNonce, revision, walletRevision, refreshWallet]);

  async function submit() {
    if (!balance || working || withdrawing || balance.pending || submittedNonce !== undefined) return;
    setWorking(true);
    setIssue(undefined);
    try {
      const atoms = balance.initialized ? parseTokenAmount(amount, decimals, "Amount") : undefined;
      if (atoms && atoms.gt(new BN(balance.walletAtoms))) throw new Error("Amount exceeds your mobile wallet balance");
      setSubmittedNonce(await moveTradingCollateral(getOutcomiaReadProgram(connection), authority, mint, atoms));
    } catch (error) {
      setIssue(error instanceof Error ? error.message : "Couldn’t update the trading balance");
      setRevision((value) => value + 1);
    } finally {
      setWorking(false);
    }
  }

  const locked = balance && new BN(balance.lockedAtoms);
  const canMove = balance?.sponsorEnabled && !balance.hybrid && !readFailed;
  const pending = submittedNonce !== undefined || balance?.pending;

  return (
    <section className="mobile-wallet-funding" aria-label="Trading balance">
      <h3>Trading balance</h3>
      {readFailed && <p role="alert">Couldn’t verify the trading balance.</p>}
      {!balance && !readFailed && <p role="status">Checking the trading balance…</p>}
      {balance?.initialized && (
        <>
          <p>Available {formatAtomicAmount(new BN(balance.freeAtoms), decimals)} {mobileSymbol(mint)}</p>
          {!!locked && !locked.isZero() && <p>Locked {formatAtomicAmount(locked, decimals)} {mobileSymbol(mint)}</p>}
        </>
      )}
      {balance?.sponsorEnabled && balance.hybrid && <p>Moving funds requires your passkey and a Falcon-512 signer.</p>}
      {pending && !readFailed && <p role="status">Waiting for Solana to finalize the collateral update…</p>}
      {canMove && !pending && (
        balance.initialized ? (
          <form className="mobile-wallet-funding-form" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
            <label>
              Amount to move
              <input type="text" inputMode="decimal" autoComplete="off" value={amount}
                disabled={working || withdrawing} onChange={(event) => setAmount(event.target.value)} />
            </label>
            <button type="submit" className="admin-action-button"
              disabled={working || withdrawing || !amount.trim() || balance.walletAtoms === "0"}>
              Move to trading balance
            </button>
          </form>
        ) : (
          <button type="button" className="admin-action-button" disabled={working || withdrawing}
            onClick={() => void submit()}>Set up trading balance</button>
        )
      )}
      {working && <p role="status">Confirm with your passkey.</p>}
      {issue && <p role="alert">{issue}</p>}
      <button type="button" className="text-button" disabled={working || withdrawing}
        onClick={() => setRevision((value) => value + 1)}>Refresh trading balance</button>
      {balance?.sponsorEnabled && !balance.hybrid && (
        <MobileWalletWithdrawal authority={authority} balance={balance} decimals={decimals}
          disabled={working || !!pending || readFailed} onWorking={setWithdrawing} onChanged={refreshWallet} />
      )}
    </section>
  );
}
