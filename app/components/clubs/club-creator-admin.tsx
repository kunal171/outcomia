"use client";
/** Protocol admins approve and revoke club creators (docs/roadmap.md, club
 * creation tracks). Check the track's rule before granting: the program only
 * records which track was used. Revoking stops new clubs; owned clubs keep
 * running. */
import { useEffect, useMemo, useState, type FormEvent } from "react";
import Link from "next/link";
import { useConnection } from "@solana/wallet-adapter-react";
import { PublicKey } from "@solana/web3.js";
import { AppHeader } from "../app-header";
import { useI18n } from "../preferences-provider";
import { useProtocolRole } from "../protocol-role-provider";
import { getOutcomiaReadProgram } from "../../lib/outcomia";
import {
  CLUB_CREATOR_TRACKS,
  creatorTrackLabel,
  grantClubCreatorInstruction,
  readCreatorGrants,
  revokeClubCreatorInstruction,
  type ClubCreatorTrack,
} from "../../lib/clubs";
import { ClubReviewQueue } from "./club-review-queue";
import { ClubFeedback, shortKey, useClubTransaction } from "./club-transaction";

type Grants = Awaited<ReturnType<typeof readCreatorGrants>>;

function parseWallet(value: string) {
  try {
    return new PublicKey(value.trim());
  } catch {
    return null;
  }
}

export function ClubCreatorAdmin() {
  const { t } = useI18n();
  const { connection } = useConnection();
  const { role, loading } = useProtocolRole();
  const reader = useMemo(
    () => getOutcomiaReadProgram(connection),
    [connection],
  );
  const admin = role === "admin" || role === "super-admin";
  const [grants, setGrants] = useState<Grants | null>(null),
    [loadIssue, setLoadIssue] = useState<string | null>(null),
    [revision, setRevision] = useState(0),
    [walletInput, setWalletInput] = useState(""),
    [track, setTrack] = useState<ClubCreatorTrack>("leaderboard");
  const tx = useClubTransaction(() => setRevision((v) => v + 1));

  useEffect(() => {
    if (!admin) return;
    let dead = false;
    setLoadIssue(null);
    void readCreatorGrants(reader)
      .then((rows) => !dead && setGrants(rows))
      .catch(
        (e) =>
          !dead && setLoadIssue(e instanceof Error ? e.message : String(e)),
      );
    return () => {
      dead = true;
    };
  }, [reader, admin, revision]);

  async function grant(event: FormEvent) {
    event.preventDefault();
    const wallet = parseWallet(walletInput);
    if (!wallet) return tx.setIssue("Enter a valid Solana wallet address.");
    if (grants?.some((g) => g.account.wallet.equals(wallet)))
      return tx.setIssue(
        "This wallet is already approved. Revoke it first to change its track.",
      );
    const done = await tx.run(async (p, signer) => [
      await grantClubCreatorInstruction(p, signer, wallet, track),
    ]);
    if (done) setWalletInput("");
  }

  const rule = CLUB_CREATOR_TRACKS.find(([key]) => key === track)?.[2];
  return (
    <div className="app-shell">
      <AppHeader />
      <main className="route-shell route-shell-narrow">
        <div className="route-heading">
          <h1>{t("Club creators")}</h1>
          <p>
            {t(
              "Only approved wallets can open clubs or accept club ownership. Check the track's rule before approving. Revoking stops new clubs; existing clubs keep running.",
            )}
          </p>
        </div>
        {loading ? (
          <div className="access-card">{t("Checking role…")}</div>
        ) : !admin ? (
          <div className="access-card">
            {t("An active administrator role is required.")}
          </div>
        ) : (
          <div className="ct-admin">
            <ClubReviewQueue tx={tx} />
            <section className="ui-card">
              <h2 className="ui-h3">{t("Approve a wallet")}</h2>
              <form className="club-form" onSubmit={(e) => void grant(e)}>
                <label className="ui-field">
                  <span>{t("Wallet")}</span>
                  <input
                    className="ui-input"
                    required
                    value={walletInput}
                    disabled={tx.pending}
                    onChange={(e) => setWalletInput(e.target.value)}
                  />
                </label>
                <label className="ui-field">
                  <span>{t("Track")}</span>
                  <select
                    className="ui-input"
                    value={track}
                    disabled={tx.pending}
                    onChange={(e) =>
                      setTrack(e.target.value as ClubCreatorTrack)
                    }
                  >
                    {CLUB_CREATOR_TRACKS.map(([key, label]) => (
                      <option key={key} value={key}>
                        {t(label)}
                      </option>
                    ))}
                  </select>
                </label>
                {rule && <p className="club-help">{t(rule)}</p>}
                <button
                  className="ui-btn ui-btn-primary"
                  type="submit"
                  disabled={tx.pending || !walletInput}
                >
                  {t("Approve")}
                </button>
              </form>
            </section>
            <section className="ui-card">
              <div className="club-card-head">
                <h2 className="ui-h3">{t("Approved wallets")}</h2>
                {grants && grants.length > 0 && (
                  <span className="ui-badge">{String(grants.length)}</span>
                )}
              </div>
              {loadIssue && (
                <p className="ui-notice" role="alert">
                  {t(loadIssue)}
                </p>
              )}
              {!grants && !loadIssue && (
                <p className="club-muted">{t("Loading…")}</p>
              )}
              {grants?.length === 0 && (
                <p className="club-muted">
                  {t("No wallets are approved yet.")}
                </p>
              )}
              {grants && grants.length > 0 && (
                <ul className="ui-list">
                  {grants.map(({ account }) => (
                    <li className="ui-row" key={account.wallet.toBase58()}>
                      <div>
                        <p className="ui-row-title">
                          <Link href={`/u/${account.wallet.toBase58()}`}>
                            {shortKey(account.wallet)}
                          </Link>
                        </p>
                        <p className="ui-row-meta">
                          {t("{value0} · approved by {value1} on {value2}", {
                            value0: t(
                              creatorTrackLabel(account.track) ?? "Unknown",
                            ),
                            value1: shortKey(account.grantedBy),
                            value2: new Date(
                              account.grantedAt.toNumber() * 1000,
                            ).toLocaleDateString(),
                          })}
                        </p>
                      </div>
                      <button
                        type="button"
                        className="ui-btn ui-btn-sm club-danger"
                        disabled={tx.pending}
                        onClick={() =>
                          void tx.run(async (p, signer) => [
                            await revokeClubCreatorInstruction(
                              p,
                              signer,
                              account,
                            ),
                          ])
                        }
                      >
                        {t("Revoke")}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>
        )}
        <ClubFeedback issue={tx.issue} signature={tx.signature} />
      </main>
    </div>
  );
}
