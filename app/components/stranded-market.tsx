"use client";
/** A market past its resolution time with no proposal: explains when it can be
 * voided, and lets an admin without a conflict do it (docs/clubs.md, Stranded
 * markets). The program enforces every rule. */
import { useState } from "react";
import { useAnchorWallet, useConnection } from "@solana/wallet-adapter-react";
import { Transaction, type PublicKey } from "@solana/web3.js";
import type { AnchorProvider } from "@anchor-lang/core";
import { useI18n } from "./preferences-provider";
import { useProtocolRole } from "./protocol-role-provider";
import { getOutcomiaProgram, transactionExplorerUrl } from "../lib/outcomia";
import {
  strandedAt,
  voidStrandedInstruction,
  type MarketFamily,
  type MarketSchedule,
} from "../lib/disputes";

export function StrandedMarket({
  family,
  address,
  status,
  proposed,
  schedule,
  club,
  onChanged,
}: {
  family: MarketFamily;
  address: PublicKey;
  status: Record<string, object>;
  proposed: boolean;
  schedule: MarketSchedule;
  /** The club of a club market. */
  club: PublicKey | null;
  onChanged: () => void;
}) {
  const { t } = useI18n();
  const { connection } = useConnection();
  const wallet = useAnchorWallet();
  const { role } = useProtocolRole();
  const [pending, setPending] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [issue, setIssue] = useState<string | null>(null);
  const [signature, setSignature] = useState<string | null>(null);
  const now = Math.floor(Date.now() / 1000);
  const opens = Math.max(
    schedule.closeTs.toNumber(),
    schedule.earliestResolutionTs?.toNumber() ?? 0,
  );
  const waiting = ("open" in status || "frozen" in status) && !proposed && now >= opens;
  if (!waiting && !signature) return null;
  const at = strandedAt(schedule);
  const admin = role === "admin" || role === "super-admin";

  async function submit() {
    if (!wallet || pending) return;
    setPending(true);
    setIssue(null);
    try {
      const p = getOutcomiaProgram(connection, wallet);
      const tx = new Transaction().add(
        await voidStrandedInstruction(p, family, wallet.publicKey, address, club),
      );
      setSignature(await (p.provider as AnchorProvider).sendAndConfirm(tx));
      onChanged();
    } catch (cause) {
      setIssue(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setPending(false);
      setConfirming(false);
    }
  }

  return (
    <section className="ui-card market-dispute" aria-label={t("Unresolved market")}>
      <h2 className="ui-h3">{t("Unresolved market")}</h2>
      {waiting && (
        <p className="club-help">
          {t(
            "Nobody proposed an outcome. From {value0} an admin with no role or position in this market can void it, and holders get the Invalid payout.",
            { value0: new Date(at * 1000).toLocaleString() },
          )}
        </p>
      )}
      {waiting && now >= at && admin && wallet && (
        <div className="ui-actions">
          {confirming ? (
            <>
              <button
                type="button"
                className="ui-btn ui-btn-no"
                disabled={pending}
                onClick={() => void submit()}
              >
                {t("Yes, resolve it as Invalid")}
              </button>
              <button type="button" className="ui-btn" onClick={() => setConfirming(false)}>
                {t("Cancel")}
              </button>
            </>
          ) : (
            <button type="button" className="ui-btn" onClick={() => setConfirming(true)}>
              {t("Void this market")}
            </button>
          )}
        </div>
      )}
      {issue && (
        <p className="ui-notice" role="alert">
          {t(issue)}
        </p>
      )}
      {signature && (
        <p className="ui-notice">
          <a href={transactionExplorerUrl(signature)} target="_blank" rel="noreferrer">
            {t("View transaction ↗")}
          </a>
        </p>
      )}
    </section>
  );
}
