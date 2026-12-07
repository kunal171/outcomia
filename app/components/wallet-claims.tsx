"use client";
import { useI18n } from "./preferences-provider";

/** Claim every settled binary payout from the Wallet page: one redeem per
 * market, packed into as few transactions as fit, sent one after another. */
import { useMemo, useState } from "react";
import Link from "next/link";
import { AnchorProvider } from "@anchor-lang/core";
import { useAnchorWallet, useConnection } from "@solana/wallet-adapter-react";
import {
  SystemProgram,
  Transaction,
  type PublicKey,
  type TransactionInstruction,
} from "@solana/web3.js";
import {
  deriveVaultAuthorityPda,
  getOutcomiaProgram,
  TOKEN_PROGRAM_ID,
} from "../lib/outcomia";
import { derivePredictionPositionPda } from "../lib/prediction";
import {
  PREDICTION_RESOLUTION_ENABLED,
  SHARED_BALANCES_ENABLED,
  assetAuthorityPda,
  assetBalancePda,
  assetCustody,
  assetVaultPda,
  sharedAccounts,
} from "../lib/shared";
import {
  ownerClubContext,
  redeemClubPredictionInstruction,
} from "../lib/clubs";
import { readableAmount } from "../lib/market-display";
import {
  claimsFrom,
  packInstructions,
  type Claim,
  type ClaimSource,
} from "../lib/claims";

type OutcomiaProgram = ReturnType<typeof getOutcomiaProgram>;

async function redeemInstruction(
  p: OutcomiaProgram,
  owner: PublicKey,
  claim: Claim,
) {
  const position = derivePredictionPositionPda(claim.market, owner);
  if (claim.club) {
    const club = await ownerClubContext(p, claim.market);
    if (!club) throw new Error("Club market binding not found");
    return redeemClubPredictionInstruction(
      p,
      owner,
      club,
      claim.market,
      claim.mint,
      position,
      claim.yes,
      claim.no,
    );
  }
  return p.methods
    .redeemPrediction(claim.yes, claim.no)
    .accountsPartial({
      owner,
      market: claim.market,
      position,
      mint: claim.mint,
      assetBalance: assetBalancePda(owner, claim.mint),
      assetAuthority: assetAuthorityPda(claim.mint),
      assetVault: assetVaultPda(claim.mint),
      marketAuthority: deriveVaultAuthorityPda(claim.market),
      marketVault: claim.vault,
      tokenProgram: TOKEN_PROGRAM_ID,
    })
    .instruction();
}

function short(key: PublicKey) {
  const value = key.toBase58();
  return `${value.slice(0, 6)}…${value.slice(-6)}`;
}

export function WalletClaims({
  holdings,
  onClaimed,
}: {
  holdings: readonly ClaimSource[];
  onClaimed: () => void;
}) {
  const { t } = useI18n();
  const wallet = useAnchorWallet(),
    { connection } = useConnection();
  const claims = useMemo(() => claimsFrom(holdings), [holdings]);
  const [step, setStep] = useState<{ at: number; of: number } | null>(null),
    [issue, setIssue] = useState<string | null>(null),
    [claimed, setClaimed] = useState(false);
  if (!SHARED_BALANCES_ENABLED || !PREDICTION_RESOLUTION_ENABLED || !wallet)
    return null;
  if (!claims.length && !claimed && !issue) return null;

  async function claimAll() {
    if (!wallet || step) return;
    setIssue(null);
    setClaimed(false);
    let sent = 0;
    try {
      const p = getOutcomiaProgram(connection, wallet),
        owner = wallet.publicKey;
      // A payout lands in the shared balance for its token; open it once.
      const missing = new Set<string>();
      for (const mint of new Set(claims.map((c) => c.mint.toBase58()))) {
        const claim = claims.find((c) => c.mint.toBase58() === mint)!;
        if (
          !(await sharedAccounts(p).assetBalance.fetchNullable(
            assetBalancePda(owner, claim.mint),
          ))
        )
          missing.add(mint);
      }
      const groups: TransactionInstruction[][] = [];
      for (const claim of claims) {
        const group: TransactionInstruction[] = [];
        if (missing.delete(claim.mint.toBase58()))
          group.push(
            await p.methods
              .initializeAssetBalance()
              .accountsPartial({
                ...assetCustody(owner, claim.mint),
                tokenProgram: TOKEN_PROGRAM_ID,
                systemProgram: SystemProgram.programId,
              })
              .instruction(),
          );
        group.push(await redeemInstruction(p, owner, claim));
        groups.push(group);
      }
      const batches = packInstructions(groups, owner);
      for (const [i, batch] of batches.entries()) {
        setStep({ at: i + 1, of: batches.length });
        await (p.provider as AnchorProvider).sendAndConfirm(
          new Transaction().add(...batch),
        );
        sent++;
      }
      setClaimed(true);
    } catch (cause) {
      setIssue(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setStep(null);
      if (sent) onClaimed();
    }
  }

  return (
    <div className="wallet-claims" aria-live="polite">
      {claims.length > 0 && (
        <>
          <div className="wallet-claims-head">
            <div>
              <h3>{t("Claimable payouts")}</h3>
              <p className="wallet-muted">
                {t(
                  "Payouts go to your Outcomia balance, ready to trade or withdraw.",
                )}
              </p>
            </div>
            <button
              type="button"
              className="ui-btn ui-btn-primary"
              disabled={!!step}
              onClick={() => void claimAll()}
            >
              {step
                ? t("Confirm transaction {value0} of {value1}…", {
                    value0: step.at,
                    value1: step.of,
                  })
                : t("Claim all")}
            </button>
          </div>
          <ul className="wallet-claims-list">
            {claims.map((claim) => (
              <li key={claim.market.toBase58()}>
                <Link href={`/predictions/${claim.market.toBase58()}#position`}>
                  {claim.name ?? short(claim.market)}
                </Link>
                <strong>
                  {`${readableAmount(claim.payout, claim.decimals)} ${claim.symbol}`}
                </strong>
              </li>
            ))}
          </ul>
          {claims.some((claim) => claim.locked) && (
            <p className="wallet-muted">
              {t(
                "Contracts in open orders are not included. Cancel those orders on the market page first.",
              )}
            </p>
          )}
        </>
      )}
      {issue && (
        <p className="wallet-read-error" role="alert">
          {t(issue)}
        </p>
      )}
      {claimed && !claims.length && (
        <p className="wallet-muted">{t("Payouts claimed.")}</p>
      )}
    </div>
  );
}
