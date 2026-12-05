"use client";
import Link from "next/link";
import type { Program } from "@anchor-lang/core";
import type { PublicKey, TransactionInstruction } from "@solana/web3.js";
import {
  createAssociatedTokenAccountIdempotentInstruction,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import { useI18n } from "../preferences-provider";
import { readableAmount } from "../../lib/market-display";
import { statusLabel } from "../../lib/multi-outcome";
import { membersOnly, type ClubMultiMarketRow } from "../../lib/clubs";
import {
  clubFeesInstruction,
  clubSettleInstruction,
  multiSettleState,
} from "../../lib/club-multi-outcome";
import { shortKey } from "./club-transaction";

/** A club's multi-outcome markets, with the owner's fee withdrawal and the
 * permissionless settlement, as for binary club markets. */
export function ClubMultiMarkets({
  club,
  rows,
  owner,
  wallet,
  pending,
  now,
  run,
}: {
  club: PublicKey;
  rows: ClubMultiMarketRow[];
  owner: boolean;
  wallet: boolean;
  pending: boolean;
  now: number;
  run: (
    build: (p: Program, signer: PublicKey) => Promise<TransactionInstruction[]>,
  ) => void;
}) {
  const { t } = useI18n();
  return (
    <>
      <h3 className="ui-h4">{t("Multi-outcome markets")}</h3>
      <ul className="ui-list">
        {rows.map((row) => {
          const fees = row.binding.accruedClubFees;
          // Collateral decimals: the payout is one whole token.
          const decimals =
            row.market.terms.payoutPerContract.toString().length - 1;
          const state = multiSettleState(row.market, fees, row.settled, now);
          return (
            <li className="ui-row club-market-row" key={row.address.toBase58()}>
              <Link
                className="club-market-link"
                href={`/predictions/multi/${row.address.toBase58()}`}
              >
                <p className="ui-row-title">
                  {row.metadata?.displayName ?? shortKey(row.address)}
                </p>
                <div className="club-badges">
                  <span className="ui-badge ui-badge-accent">
                    {t(statusLabel(row.market))}
                  </span>
                  <span className="ui-badge">
                    {t("{count} outcomes", {
                      count: String(row.market.terms.outcomeLabels.length),
                    })}
                  </span>
                  <span className="ui-badge">
                    {membersOnly(row.binding) ? t("Members only") : t("Public")}
                  </span>
                </div>
              </Link>
              {owner && !fees.isZero() && (
                <button
                  type="button"
                  className="ui-btn ui-btn-sm"
                  disabled={pending}
                  onClick={() =>
                    run(async (p, signer) => {
                      const mint = row.market.collateralMint;
                      const destination = getAssociatedTokenAddressSync(
                        mint,
                        signer,
                      );
                      return [
                        createAssociatedTokenAccountIdempotentInstruction(
                          signer,
                          destination,
                          signer,
                          mint,
                        ),
                        await clubFeesInstruction(
                          p,
                          signer,
                          club,
                          row.address,
                          mint,
                          destination,
                          fees,
                        ),
                      ];
                    })
                  }
                >
                  {t("Withdraw {value0} club fees", {
                    value0:
                      `${readableAmount(fees, decimals)} ${row.metadata?.quoteSymbol ?? ""}`.trim(),
                  })}
                </button>
              )}
              {state === "settled" && (
                <span className="ui-badge">{t("Settled")}</span>
              )}
              {state === "fees" && (
                <span className="ui-badge ui-badge-warn">
                  {t("Withdraw club fees to settle")}
                </span>
              )}
              {state === "ready" && wallet && (
                <button
                  type="button"
                  className="ui-btn ui-btn-sm"
                  disabled={pending}
                  onClick={() =>
                    run(async (p, signer) => [
                      await clubSettleInstruction(p, signer, club, row.address),
                    ])
                  }
                >
                  {t("Settle")}
                </button>
              )}
              <span className="club-row-arrow" aria-hidden="true">
                →
              </span>
            </li>
          );
        })}
      </ul>
    </>
  );
}
