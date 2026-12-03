"use client";
/** Super admin: the list of tokens club markets may use as collateral. Club
 * creators can pick only from it, and the token label comes from it. */
import { useEffect, useMemo, useState, type FormEvent } from "react";
import { useAnchorWallet, useConnection } from "@solana/wallet-adapter-react";
import { PublicKey, Transaction } from "@solana/web3.js";
import type { AnchorProvider } from "@anchor-lang/core";
import { useI18n } from "./preferences-provider";
import { getOutcomiaProgram, getOutcomiaReadProgram } from "../lib/outcomia";
import {
  readCollateralTokens,
  setCollateralMintInstruction,
  type CollateralToken,
} from "../lib/clubs";

const SYMBOL = /^[A-Za-z0-9._-]{1,16}$/;

export function CollateralTokensAdmin() {
  const { t } = useI18n();
  const { connection } = useConnection();
  const wallet = useAnchorWallet();
  const reader = useMemo(
    () => getOutcomiaReadProgram(connection),
    [connection],
  );
  const [tokens, setTokens] = useState<CollateralToken[] | null>(null);
  const [mint, setMint] = useState("");
  const [symbol, setSymbol] = useState("");
  const [pending, setPending] = useState<string | null>(null);
  const [issue, setIssue] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    let dead = false;
    readCollateralTokens(reader)
      .then((rows) => !dead && setTokens(rows))
      .catch(() => !dead && setTokens([]));
    return () => {
      dead = true;
    };
  }, [reader, revision]);

  const mintKey = useMemo(() => {
    try {
      return new PublicKey(mint.trim());
    } catch {
      return null;
    }
  }, [mint]);

  async function save(key: PublicKey, label: string, enabled: boolean) {
    if (!wallet) return;
    setPending(key.toBase58());
    setIssue(null);
    try {
      const program = getOutcomiaProgram(connection, wallet);
      await (program.provider as AnchorProvider).sendAndConfirm(
        new Transaction().add(
          await setCollateralMintInstruction(
            program,
            wallet.publicKey,
            key,
            label,
            enabled,
          ),
        ),
      );
      setRevision((v) => v + 1);
      return true;
    } catch (e) {
      setIssue(e instanceof Error ? e.message : String(e));
      return false;
    } finally {
      setPending(null);
    }
  }

  async function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!mintKey || !SYMBOL.test(symbol)) return;
    if (await save(mintKey, symbol, true)) {
      setMint("");
      setSymbol("");
    }
  }

  return (
    <section className="admin-card">
      <div className="card-label">{t("Clubs")}</div>
      <h2>{t("Club collateral tokens")}</h2>
      <p>
        {t(
          "Club markets can use only these tokens, and show the label set here. Turning one off stops new markets; existing ones keep working.",
        )}
      </p>
      {tokens === null ? (
        <p>{t("Loading…")}</p>
      ) : tokens.length === 0 ? (
        <p>
          {t(
            "No tokens yet. Club creators can't make markets until you add one.",
          )}
        </p>
      ) : (
        <div className="admin-list">
          {tokens.map((x) => (
            <article key={x.mint.toBase58()} className="admin-list-item">
              <div>
                <strong>{x.symbol}</strong> <code>{x.mint.toBase58()}</code>{" "}
                <span>{x.enabled ? t("Allowed") : t("Off")}</span>
              </div>
              <button
                type="button"
                className="admin-action-button"
                disabled={pending !== null || !wallet}
                onClick={() => void save(x.mint, x.symbol, !x.enabled)}
              >
                {pending === x.mint.toBase58()
                  ? t("Saving…")
                  : x.enabled
                    ? t("Turn off")
                    : t("Turn on")}
              </button>
            </article>
          ))}
        </div>
      )}
      <form className="admin-form" onSubmit={add}>
        <label>
          {t("Token mint")}
          <input
            value={mint}
            onChange={(e) => setMint(e.target.value)}
            aria-invalid={!!mint && !mintKey}
            disabled={pending !== null}
            placeholder={t("SPL token mint address")}
          />
        </label>
        <label>
          {t("Label")}
          <input
            value={symbol}
            maxLength={16}
            onChange={(e) => setSymbol(e.target.value.trim())}
            aria-invalid={!!symbol && !SYMBOL.test(symbol)}
            disabled={pending !== null}
            placeholder="USDC"
          />
        </label>
        <button
          className="primary-button"
          type="submit"
          disabled={
            !wallet || !mintKey || !SYMBOL.test(symbol) || pending !== null
          }
        >
          {t("Add or update token")}
        </button>
      </form>
      {issue && (
        <p className="transaction-message transaction-error">{t(issue)}</p>
      )}
    </section>
  );
}
