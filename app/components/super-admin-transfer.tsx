"use client";
/** Two-step super admin handover. The super admin proposes a wallet; that
 * wallet accepts here. Other wallets see nothing. */
import { useEffect, useMemo, useState, type FormEvent } from "react";
import { useAnchorWallet, useConnection } from "@solana/wallet-adapter-react";
import { PublicKey, SystemProgram } from "@solana/web3.js";
import { useI18n } from "./preferences-provider";
import {
  deriveProtocolConfigPda,
  deriveSuperAdminTransferPda,
  getOutcomiaAccounts,
  getOutcomiaProgram,
  getOutcomiaReadProgram,
} from "../lib/outcomia";

type Pending = { proposer: PublicKey; newSuperAdmin: PublicKey };

export function SuperAdminTransfer({
  isSuperAdmin,
  onAccepted,
}: {
  isSuperAdmin: boolean;
  onAccepted: () => void;
}) {
  const { t } = useI18n();
  const { connection } = useConnection();
  const wallet = useAnchorWallet();
  const reader = useMemo(
    () => getOutcomiaReadProgram(connection),
    [connection],
  );
  const [pending, setPending] = useState<Pending | null>(null);
  const [next, setNext] = useState("");
  const [busy, setBusy] = useState(false);
  const [issue, setIssue] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    let dead = false;
    getOutcomiaAccounts(reader)
      .superAdminTransfer.fetchNullable(deriveSuperAdminTransferPda())
      .then((value) => !dead && setPending(value))
      .catch(() => !dead && setPending(null));
    return () => {
      dead = true;
    };
  }, [reader, revision]);

  const nextKey = useMemo(() => {
    try {
      return new PublicKey(next.trim());
    } catch {
      return null;
    }
  }, [next]);

  async function run(build: () => Promise<unknown>) {
    setBusy(true);
    setIssue(null);
    try {
      await build();
      setRevision((v) => v + 1);
      return true;
    } catch (e) {
      setIssue(e instanceof Error ? e.message : String(e));
      return false;
    } finally {
      setBusy(false);
    }
  }
  const accounts = () => ({
    protocolConfig: deriveProtocolConfigPda(),
    transfer: deriveSuperAdminTransferPda(),
  });

  async function propose(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!wallet || !nextKey) return;
    const program = getOutcomiaProgram(connection, wallet);
    if (
      await run(() =>
        program.methods
          .proposeSuperAdmin(nextKey)
          .accountsStrict({
            superAdmin: wallet.publicKey,
            ...accounts(),
            systemProgram: SystemProgram.programId,
          })
          .rpc(),
      )
    )
      setNext("");
  }
  const cancel = () =>
    wallet &&
    run(() =>
      getOutcomiaProgram(connection, wallet)
        .methods.cancelSuperAdminTransfer()
        .accountsStrict({ superAdmin: wallet.publicKey, ...accounts() })
        .rpc(),
    );
  const accept = async () => {
    if (!wallet || !pending) return;
    const ok = await run(() =>
      getOutcomiaProgram(connection, wallet)
        .methods.acceptSuperAdmin()
        .accountsStrict({
          newSuperAdmin: wallet.publicKey,
          ...accounts(),
          proposer: pending.proposer,
        })
        .rpc(),
    );
    if (ok) onAccepted();
  };

  const isNext =
    !!wallet && !!pending && pending.newSuperAdmin.equals(wallet.publicKey);
  if (!isSuperAdmin && !isNext) return null;

  return (
    <section className="admin-card">
      <div className="card-label">{t("Governance")}</div>
      <h2>{t("Super admin handover")}</h2>
      {isNext ? (
        <>
          <p>
            {t(
              "This wallet was proposed as the super admin. Accepting moves every super admin power to it.",
            )}
          </p>
          <button
            className="primary-button"
            type="button"
            disabled={busy}
            onClick={() => void accept()}
          >
            {busy ? t("Saving…") : t("Accept the super admin role")}
          </button>
        </>
      ) : (
        <>
          <p>
            {t(
              "The role moves only when the proposed wallet accepts. Until then you can replace or cancel the proposal.",
            )}
          </p>
          {pending && (
            <div className="admin-list-item">
              <div>
                {t("Proposed:")} <code>{pending.newSuperAdmin.toBase58()}</code>
              </div>
              <button
                type="button"
                className="admin-action-button"
                disabled={busy}
                onClick={() => void cancel()}
              >
                {t("Cancel")}
              </button>
            </div>
          )}
          <form className="admin-form" onSubmit={propose}>
            <label>
              {t("New super admin wallet")}
              <input
                value={next}
                onChange={(e) => setNext(e.target.value)}
                aria-invalid={!!next && !nextKey}
                disabled={busy}
                autoComplete="off"
              />
            </label>
            <button
              className="primary-button"
              type="submit"
              disabled={!wallet || !nextKey || busy}
            >
              {t("Propose")}
            </button>
          </form>
        </>
      )}
      {issue && (
        <p className="transaction-message transaction-error">{t(issue)}</p>
      )}
    </section>
  );
}
