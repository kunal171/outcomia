"use client";

import { BN } from "@anchor-lang/core";
import { useAnchorWallet, useConnection } from "@solana/wallet-adapter-react";
import { PublicKey } from "@solana/web3.js";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { DEVNET_USDC_MINT, TEST_USDC_MINT, isMobileMint, mobileSymbol, type MobileMint } from "../lib/collateral-display";
import { formatAtomicAmount, transactionExplorerUrl } from "../lib/outcomia";
import { buildMobileFundingTransfer, readMobileFunding, type MobileFunding } from "../lib/smart-wallet/funding";
import { MobileWalletCollateral } from "./mobile-wallet-collateral";
import { createGuardedProvider } from "../lib/transactions/provider";

/** Receives test USDC into the verified PDA's wallet balance. */
export function MobileWalletFunding({ address }: { address: string }) {
  const [mint, setMint] = useState<MobileMint>(() => {
    const requested = typeof window === "undefined" ? "" : new URL(window.location.href).searchParams.get("mint");
    return requested && isMobileMint(requested) ? requested : TEST_USDC_MINT;
  });
  return (
    <>
      <label>Collateral token
        <select value={mint} onChange={(event) => {
          const value = event.target.value;
          if (isMobileMint(value)) setMint(value);
        }}>
          {([TEST_USDC_MINT, DEVNET_USDC_MINT] as const).map((value) => (
            <option key={value} value={value}>{mobileSymbol(value)}</option>
          ))}
        </select>
      </label>
      <FundingPanel key={address + mint} address={address} mint={mint} />
    </>
  );
}

function FundingPanel({ address, mint }: { address: string; mint: MobileMint }) {
  const authority = useMemo(() => new PublicKey(address), [address]);
  const { connection } = useConnection();
  const wallet = useAnchorWallet();
  const [funding, setFunding] = useState<MobileFunding>();
  const [readError, setReadError] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const refreshWallet = useCallback(() => setRefresh((value) => value + 1), []);
  const [amount, setAmount] = useState("");
  const [sending, setSending] = useState(false);
  const [actionError, setActionError] = useState<string>();
  const [signature, setSignature] = useState<string>();
  const [copied, setCopied] = useState(false);
  const connectedWallet = useRef(wallet?.publicKey.toBase58());
  connectedWallet.current = wallet?.publicKey.toBase58();

  useEffect(() => {
    let cancelled = false;
    void readMobileFunding(connection, authority, mint).then((value) => {
      if (!cancelled) {
        setFunding(value);
        setReadError(false);
      }
    }).catch(() => {
      if (!cancelled) {
        setFunding(undefined);
        setReadError(true);
      }
    });
    return () => { cancelled = true; };
  }, [authority, connection, mint, refresh]);

  async function send() {
    if (!wallet || sending) return;
    const sender = wallet.publicKey.toBase58();
    setSending(true);
    setActionError(undefined);
    setSignature(undefined);
    try {
      const tx = await buildMobileFundingTransfer(connection, wallet.publicKey, authority, amount, mint);
      if (sender !== connectedWallet.current) throw new Error("The connected wallet changed");
      const sent = await createGuardedProvider(connection, wallet).sendAndConfirm(tx);
      setSignature(sent);
      setAmount("");
      refreshWallet();
    } catch (error) {
      setActionError(error instanceof Error ? error.message : "Couldn’t send test USDC");
    } finally {
      setSending(false);
    }
  }

  async function copy() {
    if (funding?.status !== "ready") return;
    setActionError(undefined);
    try {
      await navigator.clipboard.writeText(funding.address.toBase58());
      setCopied(true);
    } catch {
      setActionError("Couldn’t copy the address");
    }
  }

  return (
    <section className="mobile-wallet-funding" aria-label={`Receive ${mobileSymbol(mint)}`}>
      <h3>Receive {mobileSymbol(mint)}</h3>
      <p>Solana devnet · Mint <code>{mint}</code></p>
      {readError && <p role="alert">Couldn’t verify the receive account.</p>}
      {!funding && !readError && <p role="status">Checking the receive account…</p>}
      {funding?.status === "missing" && (
        <p>The token account will be created with the first transfer from a connected wallet.</p>
      )}
      {funding?.status === "frozen" && <p role="alert">The receive account is frozen.</p>}
      {funding?.status === "ready" && (
        <>
          <p>Token account <code>{funding.address.toBase58()}</code></p>
          <p>Wallet balance {formatAtomicAmount(new BN(funding.amount.toString()), funding.decimals)} {mobileSymbol(mint)}</p>
          <button type="button" className="text-button" onClick={() => void copy()}>
            {copied ? "Address copied" : "Copy token account"}
          </button>
        </>
      )}
      {wallet && funding && funding.status !== "frozen" && (
        <form className="mobile-wallet-funding-form" onSubmit={(event) => { event.preventDefault(); void send(); }}>
          <label>
            Amount
            <input type="text" inputMode="decimal" autoComplete="off" value={amount}
              disabled={sending} onChange={(event) => setAmount(event.target.value)} />
          </label>
          <button type="submit" className="admin-action-button" disabled={sending || !amount.trim()}>
            {sending ? "Sending…" : "Send from connected wallet"}
          </button>
        </form>
      )}
      <button type="button" className="text-button" disabled={sending}
        onClick={refreshWallet}>Refresh receive account</button>
      {signature && (
        <p role="status">
          Transfer confirmed. <a href={transactionExplorerUrl(signature)} target="_blank" rel="noreferrer">View transaction</a>
        </p>
      )}
      {actionError && <p role="alert">{actionError}</p>}
      {funding && funding.status !== "frozen" && (
        <MobileWalletCollateral mint={mint} authority={authority} decimals={funding.decimals} walletRevision={refresh} refreshWallet={refreshWallet} />
      )}
    </section>
  );
}
