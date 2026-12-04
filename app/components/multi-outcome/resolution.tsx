"use client";
import { sweepMultiOutcomeInstructions } from "../../lib/fee-sweep";
import { StrandedMarket } from "../stranded-market";
import { useState } from "react";
import { Transaction, SystemProgram } from "@solana/web3.js";
import { deriveAdminRecordPda } from "../../lib/outcomia";
import { disputeConfigPda, marketDisputePda } from "../../lib/disputes";
import { MarketDispute, useFinalizeGate } from "../market-dispute";
import { multiBookPda } from "../../lib/multi-outcome";
import { useProtocolRole } from "../protocol-role-provider";
import { resolutionAvailability } from "../../lib/multi-outcome-lifecycle";
import { useMarketClock } from "./use-clock";
import type { MultiSession } from "./use-market";
import { useI18n } from "../preferences-provider";
import {
  clubAdvanceInstruction,
  clubBookInstruction,
  clubCloseTradingInstruction,
  clubOpenInstruction,
  clubPriceAccount,
  clubProposeInstruction,
} from "../../lib/club-multi-outcome";
export function MultiResolution({ session: s }: { session: MultiSession }) {
  const [result, setResult] = useState("invalid"),
    [uri, setUri] = useState(""),
    [hash, setHash] = useState("");
  const now = useMarketClock(),
    { t } = useI18n();
  const { role } = useProtocolRole(),
    d = s.data;
  const gate = useFinalizeGate(
    d?.key ?? null,
    d?.market.proposal,
    d?.market.terms.resolutionDelaySeconds,
    d?.market.status,
  );
  if (!d) return null;
  const ready = !!s.wallet && !!s.signed && !s.busy && !s.loading,
    club = d.club,
    admin = club ? club.admin : role === "admin" || role === "super-admin";
  // Club markets: club admins and the creator manage; any club admin
  // resolves under the stored resolver's schedule (the program uses it only
  // for timing).
  const creator = club
    ? club.manager
    : admin && !!s.wallet?.publicKey.equals(d.market.authority);
  const closed = now >= d.market.terms.closeTs.toNumber();
  const availability = resolutionAvailability(
    d.market,
    club
      ? club.admin
        ? d.market.terms.resolver
        : null
      : (s.wallet?.publicKey ?? null),
    admin,
    now,
  );
  const proposed = d.market.proposal,
    readyAt = availability.matureAt?.toNumber() ?? null;
  const advance = (action: number) =>
    void s.send(async () => {
      if (!s.signed || !s.wallet) throw new Error("Connect a wallet.");
      const tx = new Transaction().add(
        club
          ? await clubAdvanceInstruction(s.signed, d.key, action)
          : await s.signed.methods
              .advanceMultiOutcome(action)
              .accountsStrict({
                market: d.key,
                dispute: marketDisputePda(d.key),
              })
              .instruction(),
      );
      // Finalizing also sweeps the market's earned fees to the treasury.
      if (
        (action === 2 || action === 3) &&
        d.book &&
        !d.book.book.accruedCollateralFees.isZero()
      )
        tx.add(
          ...(await sweepMultiOutcomeInstructions(
            s.signed,
            s.wallet.publicKey,
            d.key,
            d.market.collateralMint,
          )),
        );
      return tx;
    });
  const manage = (action: "open" | "close" | "book") =>
    void s.send(async () => {
      if (!s.signed || !s.wallet) throw new Error("Connect a wallet.");
      if (club) {
        const actor = s.wallet.publicKey,
          clubKey = club.trading.club;
        return new Transaction().add(
          action === "book"
            ? await clubBookInstruction(s.signed, actor, d.key, clubKey)
            : action === "open"
              ? await clubOpenInstruction(
                  s.signed,
                  actor,
                  d.key,
                  clubKey,
                  await clubPriceAccount(
                    s.reader,
                    s.reader.provider.connection,
                    clubKey,
                  ),
                )
              : await clubCloseTradingInstruction(
                  s.signed,
                  actor,
                  d.key,
                  clubKey,
                ),
        );
      }
      const accounts = {
        authority: s.wallet.publicKey,
        market: d.key,
        adminRecord: deriveAdminRecordPda(s.wallet.publicKey),
      };
      const ix =
        action === "book"
          ? await s.signed.methods
              .initializeMultiOutcomeBook()
              .accountsStrict({
                ...accounts,
                book: multiBookPda(d.key),
                systemProgram: SystemProgram.programId,
              })
              .instruction()
          : await (
              action === "open"
                ? s.signed.methods.openMultiOutcomeMarket()
                : s.signed.methods.closeMultiOutcomeTrading()
            )
              .accountsStrict(accounts)
              .instruction();
      return new Transaction().add(ix);
    });
  const outcomeText = (o: NonNullable<typeof proposed>["outcome"]) =>
    o.winner
      ? d.market.terms.outcomeLabels[o.winner[0][0]]
      : t("Invalid (equal refunds)");
  return (
    <section aria-labelledby="multi-resolution">
      {/* The rules themselves live in the left column (MultiOutcomeRules). */}
      <h2 id="multi-resolution">{t("Resolution")}</h2>
      {!d.market.finalOutcome && !proposed && (
        <p>{t("No outcome proposed.")}</p>
      )}
      {d.market.finalOutcome && (
        <p>
          {t("Final outcome")}: {outcomeText(d.market.finalOutcome)}
        </p>
      )}
      {proposed && (
        <>
          <p>
            {t("Proposed: {outcome}. Review ends {time}.", {
              outcome: outcomeText(proposed.outcome),
              time: new Date((gate.at ?? readyAt!) * 1000).toLocaleString(),
            })}
          </p>
          <p>
            {t("Evidence")}:{" "}
            <a href={proposed.evidenceUri} target="_blank" rel="noreferrer">
              {proposed.evidenceUri}
            </a>
          </p>
          <p>
            {t("Evidence SHA-256")}:{" "}
            <code>{Buffer.from(proposed.evidenceHash).toString("hex")}</code>
          </p>
        </>
      )}
      <div className="multi-actions">
        {availability.canFreeze && (
          <button disabled={!ready} onClick={() => advance(0)}>
            {t("Freeze at cutoff")}
          </button>
        )}
        {availability.canActivateFallback && (
          <button disabled={!ready} onClick={() => advance(1)}>
            {t("Activate fallback")}
          </button>
        )}
        {availability.canFinalize && (
          <button
            disabled={!ready || gate.open || (gate.at !== null && now < gate.at)}
            onClick={() => advance(2)}
          >
            {t("Finalize outcome")}
          </button>
        )}
        {availability.canTimeout && (
          <button disabled={!ready} onClick={() => advance(3)}>
            {t("Finalize timeout as Invalid")}
          </button>
        )}
      </div>
      {availability.canPropose && (
        <form
          aria-label={t("Resolution proposal")}
          onSubmit={(e) => {
            e.preventDefault();
            void s.send(async () => {
              if (!s.signed || !s.wallet) throw new Error("Connect a wallet.");
              const url = new URL(uri);
              if (!["https:", "ar:"].includes(url.protocol))
                throw new Error("Use an HTTPS or Arweave evidence URI.");
              if (!/^[a-fA-F0-9]{64}$/.test(hash) || /^0+$/.test(hash))
                throw new Error(
                  "Enter the SHA-256 of the exact published evidence bytes.",
                );
              const outcome =
                result === "invalid"
                  ? { invalid: {} }
                  : { winner: [[Number(result)]] };
              if (club)
                return new Transaction().add(
                  await clubProposeInstruction(
                    s.signed,
                    s.wallet.publicKey,
                    d.key,
                    club.trading.club,
                    outcome,
                    uri,
                    [...Buffer.from(hash, "hex")],
                    !!proposed,
                  ),
                );
              return new Transaction().add(
                await s.signed.methods
                  .proposeMultiOutcome(
                    outcome,
                    uri,
                    [...Buffer.from(hash, "hex")],
                    !!proposed,
                  )
                  .accountsStrict({
                    resolver: s.wallet.publicKey,
                    market: d.key,
                    adminRecord: deriveAdminRecordPda(s.wallet.publicKey),
                    disputeConfig: disputeConfigPda(),
                    dispute: marketDisputePda(d.key),
                    systemProgram: SystemProgram.programId,
                  })
                  .instruction(),
              );
            });
          }}
        >
          <h3>{t(proposed ? "Correct proposal" : "Propose outcome")}</h3>
          <label>
            {t("Outcome")}
            <select value={result} onChange={(e) => setResult(e.target.value)}>
              <option value="invalid">{t("Invalid — equal refunds")}</option>
              {d.market.terms.outcomeLabels.map((v, i) => (
                <option key={i} value={i}>
                  {v}
                </option>
              ))}
            </select>
          </label>
          <label>
            {t("Evidence URI")}
            <input
              type="url"
              required
              maxLength={200}
              value={uri}
              onChange={(e) => setUri(e.target.value)}
            />
          </label>
          <label>
            {t("Evidence SHA-256")}
            <input
              required
              pattern="[a-fA-F0-9]{64}"
              value={hash}
              onChange={(e) => setHash(e.target.value)}
            />
          </label>
          <p>{t("Corrections restart the full review delay.")}</p>
          <button disabled={!ready}>{t("Review proposal in wallet")}</button>
        </form>
      )}
      {creator && (
        <details>
          <summary>{t("Manage market")}</summary>
          <div className="multi-actions">
            {!d.book && (
              <button
                disabled={!ready || closed}
                onClick={() => manage("book")}
              >
                {t("Initialize order book")}
              </button>
            )}
            {"draft" in d.market.status && (
              <button
                disabled={!ready || closed || !d.book}
                onClick={() => manage("open")}
              >
                {t("Open trading")}
              </button>
            )}
            {"open" in d.market.status && (
              <button disabled={!ready} onClick={() => manage("close")}>
                {t("Close trading")}
              </button>
            )}
          </div>
        </details>
      )}
      <MarketDispute
        family="multi"
        address={d.key}
        market={{
          status: d.market.status as Record<string, object>,
          proposal: d.market.proposal,
          resolutionDelaySeconds: d.market.terms.resolutionDelaySeconds,
          creator: d.market.authority,
          resolver: d.market.terms.resolver,
          fallback: d.market.terms.fallback,
          mint: d.market.collateralMint,
          outcomes: d.market.terms.outcomeLabels
            .map((label, value) => ({ value, label }))
            .filter((o) => proposed?.outcome.winner?.[0][0] !== o.value),
          proposedLabel: proposed ? outcomeText(proposed.outcome) : null,
        }}
        club={club?.trading.club ?? null}
        onChanged={() => void s.refresh(true)}
      />
      <StrandedMarket
        family="multi"
        address={d.key}
        status={d.market.status as Record<string, object>}
        proposed={!!d.market.proposal}
        schedule={d.market.terms}
        club={club?.trading.club ?? null}
        onChanged={() => void s.refresh(true)}
      />
    </section>
  );
}
