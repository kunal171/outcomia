"use client";
import { Transaction } from "@solana/web3.js";
import { readableAmount } from "../../lib/market-display";
import { sweepMultiOutcomeInstructions } from "../../lib/fee-sweep";
import { useProtocolRole } from "../protocol-role-provider";
import type { MultiSession } from "./use-market";
import { useI18n } from "../preferences-provider";
/** Fees are book-owned claims, never presented as a user's spendable cash.
 * Any admin may sweep them; the program only pays the protocol treasury.
 * On a club market this is the protocol's share; the club owner withdraws
 * the club's share on the club page. */
export function MultiFees({ session: s }: { session: MultiSession }) {
  const { role } = useProtocolRole(),
    { t } = useI18n();
  const d = s.data;
  if ((role !== "super-admin" && role !== "admin") || !d?.book) return null;
  const fees = d.book.book.accruedCollateralFees;
  return (
    <details>
      <summary>{t("Protocol fees")}</summary>
      <p>
        {t("{value0} earned. Sweeping sends it to the protocol treasury.", {
          value0: `${readableAmount(fees, d.decimals)} ${d.metadata?.quoteSymbol ?? t("collateral")}`,
        })}
      </p>
      <button
        type="button"
        disabled={s.busy || s.loading || fees.isZero()}
        onClick={() =>
          void s.send(async () => {
            if (!s.signed || !s.wallet) throw new Error("Connect a wallet.");
            return new Transaction().add(
              ...(await sweepMultiOutcomeInstructions(
                s.signed,
                s.wallet.publicKey,
                d.key,
                d.market.collateralMint,
              )),
            );
          })
        }
      >
        {t("Sweep fees to treasury")}
      </button>
    </details>
  );
}
