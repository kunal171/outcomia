"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import type { AnchorProvider } from "@anchor-lang/core";
import { useAnchorWallet, useConnection } from "@solana/wallet-adapter-react";
import { LAMPORTS_PER_SOL, type PublicKey } from "@solana/web3.js";
import { getOutcomiaProgram, getOutcomiaReadProgram } from "../lib/outcomia";
import { SHARED_BALANCES_ENABLED } from "../lib/shared";
import {
  buildSetup,
  readMissing,
  setupRent,
  type SetupAccount,
  type SetupTarget,
} from "../lib/trading-setup";
import { useI18n } from "./preferences-provider";
import { TransactionToast } from "./transaction-toast";

interface Props {
  mints: PublicKey[];
  /** Symbols in the same order as `mints`. */
  symbols: string[];
  position?: SetupTarget["position"];
  /** Changes whenever the page reloads, so the card rereads the chain. */
  refreshKey?: unknown;
  onChanged?: () => void;
}
/** One button that creates every account the wallet still needs here. Renders
 * nothing while disconnected or once all of them exist. */
export function TradingSetup(props: Props) {
  const { connection } = useConnection(),
    wallet = useAnchorWallet();
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  if (!SHARED_BALANCES_ENABLED || !mounted || !wallet) return null;
  const scope = props.mints.map(String).join();
  return (
    <Setup
      key={`${connection.rpcEndpoint}:${wallet.publicKey}:${props.position?.market ?? ""}:${scope}`}
      {...props}
    />
  );
}

function Setup({ mints, symbols, position, refreshKey, onChanged }: Props) {
  const { t, locale } = useI18n();
  const wallet = useAnchorWallet()!,
    { connection } = useConnection();
  // The parent's key covers every value the target is made of.
  const [target] = useState<SetupTarget>({ mints, position });
  const reader = useMemo(
    () => getOutcomiaReadProgram(connection),
    [connection],
  );
  const [missing, setMissing] = useState<SetupAccount[]>([]),
    [rent, setRent] = useState<number | null>(null),
    [pending, setPending] = useState(false),
    [issue, setIssue] = useState<string | null>(null),
    [signature, setSignature] = useState<string | null>(null),
    [revision, setRevision] = useState(0);
  const lock = useRef(false),
    alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const owner = wallet.publicKey;
  useEffect(() => {
    let dead = false;
    readMissing(reader, owner, target)
      .then(async (found) => {
        if (dead) return;
        setMissing(found);
        const lamports = await setupRent(reader, found).catch(() => null);
        if (!dead) setRent(lamports);
      })
      // A failed background read keeps what is shown; trading still works.
      .catch(() => {});
    return () => {
      dead = true;
    };
  }, [reader, owner, target, refreshKey, revision]);

  async function create() {
    if (lock.current) return;
    lock.current = true;
    setPending(true);
    setIssue(null);
    setSignature(null);
    try {
      const program = getOutcomiaProgram(connection, wallet);
      // Another tab or a first order may have created some of them already.
      const needed = await readMissing(program, owner, target);
      if (needed.length) {
        const { transaction } = await buildSetup(
          program,
          owner,
          target,
          needed,
        );
        if (!alive.current) return;
        const result = await (
          program.provider as AnchorProvider
        ).sendAndConfirm(transaction);
        if (alive.current) setSignature(result);
      }
      if (alive.current) onChanged?.();
    } catch (cause) {
      if (alive.current)
        setIssue(cause instanceof Error ? cause.message : String(cause));
    } finally {
      lock.current = false;
      if (alive.current) {
        setPending(false);
        // Reread even after an error: the transaction may have landed.
        setRevision((value) => value + 1);
      }
    }
  }

  const symbol = (mint: PublicKey) =>
    symbols[mints.findIndex((value) => value.equals(mint))] ?? "";
  const shown = missing.filter((account) => account.kind !== "vault");
  return (
    <>
      {shown.length > 0 && (
        <section className="ui-card trading-setup">
          <div>
            <h3>{t("Set up your trading account")}</h3>
            <ul>
              {shown.map((account) => (
                <li key={account.address.toBase58()}>
                  {account.kind === "balance"
                    ? t("{value0} balance, shared by all {value0} markets", {
                        value0: symbol(account.mint!),
                      })
                    : t("Your position in this market")}
                </li>
              ))}
            </ul>
            <p>
              {t("One transaction. No tokens are moved.")}{" "}
              {rent !== null &&
                t("Account rent: {value0} SOL", {
                  value0: (rent / LAMPORTS_PER_SOL).toLocaleString(locale, {
                    maximumFractionDigits: 5,
                  }),
                })}
            </p>
          </div>
          <button
            type="button"
            className="ui-btn ui-btn-primary"
            disabled={pending}
            onClick={() => void create()}
          >
            {pending
              ? t("Confirm in wallet…")
              : t("Initialize trading account")}
          </button>
          {issue && <p role="alert">{t(issue)}</p>}
        </section>
      )}
      <TransactionToast signature={signature} />
    </>
  );
}
