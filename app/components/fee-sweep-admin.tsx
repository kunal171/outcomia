"use client";
/** Every book holding earned fees, with totals per token, and one button that
 * sweeps them all to the protocol treasury in a few transactions. */
import { useEffect, useMemo, useState } from "react";
import { useAnchorWallet, useConnection } from "@solana/wallet-adapter-react";
import { PublicKey, Transaction } from "@solana/web3.js";
import { getMint } from "@solana/spl-token";
import type { AnchorProvider, BN, Program } from "@anchor-lang/core";
import { useI18n } from "./preferences-provider";
import { getOutcomiaProgram, getOutcomiaReadProgram } from "../lib/outcomia";
import { readableAmount } from "../lib/market-display";
import {
  protocolTreasury,
  sweepBookInstructions,
  sweepMultiOutcomeInstructions,
} from "../lib/fee-sweep";

interface Unswept {
  kind: "book" | "multi";
  /** Book for shared and club books, market for multi-outcome. */
  key: PublicKey;
  mint: PublicKey;
  amount: BN;
}
/** Sweeps per transaction; each adds two instructions. */
const PER_TRANSACTION = 3;

type Reader = {
  sharedBook: {
    all(): Promise<
      {
        publicKey: PublicKey;
        account: { quoteMint: PublicKey; accruedQuoteFees: BN };
      }[]
    >;
  };
  multiOutcomeBook: {
    all(): Promise<
      {
        publicKey: PublicKey;
        account: { market: PublicKey; accruedCollateralFees: BN };
      }[]
    >;
  };
  multiOutcomeMarket: {
    all(): Promise<
      { publicKey: PublicKey; account: { collateralMint: PublicKey } }[]
    >;
  };
};

async function readUnswept(p: Program): Promise<Unswept[]> {
  const a = p.account as unknown as Reader;
  const [books, multiBooks, markets] = await Promise.all([
    a.sharedBook.all(),
    a.multiOutcomeBook.all(),
    a.multiOutcomeMarket.all(),
  ]);
  const mintOf = new Map(
    markets.map((m) => [m.publicKey.toBase58(), m.account.collateralMint]),
  );
  return [
    ...books
      .filter((b) => !b.account.accruedQuoteFees.isZero())
      .map((b) => ({
        kind: "book" as const,
        key: b.publicKey,
        mint: b.account.quoteMint,
        amount: b.account.accruedQuoteFees,
      })),
    ...multiBooks
      .filter(
        (b) =>
          !b.account.accruedCollateralFees.isZero() &&
          mintOf.has(b.account.market.toBase58()),
      )
      .map((b) => ({
        kind: "multi" as const,
        key: b.account.market,
        mint: mintOf.get(b.account.market.toBase58())!,
        amount: b.account.accruedCollateralFees,
      })),
  ];
}

export function FeeSweepAdmin() {
  const { t } = useI18n();
  const { connection } = useConnection();
  const wallet = useAnchorWallet();
  const reader = useMemo(
    () => getOutcomiaReadProgram(connection),
    [connection],
  );
  const [rows, setRows] = useState<Unswept[] | null>(null);
  const [decimals, setDecimals] = useState<Record<string, number>>({});
  const [treasury, setTreasury] = useState<PublicKey | null>(null);
  const [progress, setProgress] = useState<string | null>(null);
  const [issue, setIssue] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    let dead = false;
    setRows(null);
    Promise.all([
      readUnswept(reader),
      protocolTreasury(reader).catch(() => null),
    ])
      .then(async ([list, owner]) => {
        if (dead) return;
        setRows(list);
        setTreasury(owner);
        const mints = [...new Set(list.map((r) => r.mint.toBase58()))];
        const known = await Promise.all(
          mints.map(
            async (m) =>
              [
                m,
                (await getMint(connection, new PublicKey(m))).decimals,
              ] as const,
          ),
        );
        if (!dead) setDecimals(Object.fromEntries(known));
      })
      .catch(() => !dead && setRows([]));
    return () => {
      dead = true;
    };
  }, [reader, connection, revision]);

  const totals = useMemo(() => {
    const out = new Map<string, BN>();
    for (const r of rows ?? []) {
      const k = r.mint.toBase58();
      out.set(k, out.has(k) ? out.get(k)!.add(r.amount) : r.amount);
    }
    return [...out.entries()];
  }, [rows]);

  async function sweepAll() {
    if (!wallet || !rows?.length || !treasury) return;
    setIssue(null);
    const program = getOutcomiaProgram(connection, wallet);
    const provider = program.provider as AnchorProvider;
    try {
      for (let i = 0; i < rows.length; i += PER_TRANSACTION) {
        const batch = rows.slice(i, i + PER_TRANSACTION);
        setProgress(
          t("Sweeping {value0} of {value1}…", {
            value0: Math.min(i + PER_TRANSACTION, rows.length),
            value1: rows.length,
          }),
        );
        const tx = new Transaction();
        for (const r of batch)
          tx.add(
            ...(r.kind === "book"
              ? await sweepBookInstructions(
                  program,
                  wallet.publicKey,
                  r.key,
                  r.mint,
                  treasury,
                )
              : await sweepMultiOutcomeInstructions(
                  program,
                  wallet.publicKey,
                  r.key,
                  r.mint,
                  treasury,
                )),
          );
        await provider.sendAndConfirm(tx);
      }
    } catch (e) {
      setIssue(e instanceof Error ? e.message : String(e));
    } finally {
      setProgress(null);
      setRevision((v) => v + 1);
    }
  }

  return (
    <section className="admin-card">
      <div className="card-label">{t("Fees")}</div>
      <h2>{t("Earned fees")}</h2>
      <p>
        {t(
          "Fees stay with the market that earned them until swept. A sweep sends them to the protocol treasury, the only destination the program allows.",
        )}
      </p>
      {treasury && (
        <p>
          {t("Treasury")}: <code>{treasury.toBase58()}</code>
        </p>
      )}
      {rows === null ? (
        <p>{t("Loading…")}</p>
      ) : rows.length === 0 ? (
        <p>{t("No fees to sweep.")}</p>
      ) : (
        <>
          <ul className="admin-list">
            {totals.map(([mint, amount]) => (
              <li key={mint} className="admin-list-item">
                <strong>
                  {decimals[mint] === undefined
                    ? "…"
                    : readableAmount(amount, decimals[mint])}
                </strong>{" "}
                <code>{mint}</code>
              </li>
            ))}
          </ul>
          <p>{t("{value0} markets with fees.", { value0: rows.length })}</p>
          <button
            type="button"
            className="primary-button"
            disabled={!wallet || !treasury || progress !== null}
            onClick={() => void sweepAll()}
          >
            {progress ?? t("Sweep all to treasury")}
          </button>
        </>
      )}
      {issue && (
        <p className="transaction-message transaction-error">{t(issue)}</p>
      )}
    </section>
  );
}
