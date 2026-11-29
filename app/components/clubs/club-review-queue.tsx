"use client";
/** Admin review: applications, and wallets that qualify from trade history.
 * Approving signs the on-chain grant first; the application is closed once the
 * indexer has seen that grant. */
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { PublicKey } from "@solana/web3.js";
import { useI18n } from "../preferences-provider";
import { useWalletSession } from "../wallet-session-provider";
import { INDEXER_ENABLED } from "../../lib/graphql/client";
import {
  creatorTrackLabel,
  grantClubCreatorInstruction,
  type ClubCreatorTrack,
} from "../../lib/clubs";
import {
  MEASURED_TRACKS,
  clubApplications,
  decideClubApplication,
  progressSteps,
  qualifiedClubWallets,
  type ClubApplication,
  type ClubProgress,
} from "../../lib/graphql/club-applications";
import { shortKey, type useClubTransaction } from "./club-transaction";

type Tx = ReturnType<typeof useClubTransaction>;
const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function ClubReviewQueue({ tx }: { tx: Tx }) {
  const { t } = useI18n();
  const session = useWalletSession();
  const address = tx.wallet?.publicKey.toBase58();
  const signedIn = !!address && session?.user?.wallet === address;
  const [apps, setApps] = useState<ClubApplication[] | null>(null);
  const [wallets, setWallets] = useState<ClubProgress[] | null>(null);
  const [appsIssue, setAppsIssue] = useState<string | null>(null);
  const [walletsIssue, setWalletsIssue] = useState<string | null>(null);
  const [issue, setIssue] = useState<string | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const request = useRef(0);

  const load = useCallback(async () => {
    const current = ++request.current;
    const live = () => request.current === current;
    await Promise.all([
      clubApplications()
        .then((rows) => {
          if (!live()) return;
          setApps(rows);
          setAppsIssue(null);
        })
        .catch((e) => live() && setAppsIssue(messageOf(e))),
      qualifiedClubWallets()
        .then((rows) => {
          if (!live()) return;
          setWallets(rows);
          setWalletsIssue(null);
        })
        .catch((e) => live() && setWalletsIssue(messageOf(e))),
    ]);
  }, []);
  useEffect(() => {
    setApps(null);
    setWallets(null);
    if (INDEXER_ENABLED && signedIn) void load();
    return () => {
      request.current++;
    };
  }, [signedIn, address, load]);

  async function act(action: () => Promise<unknown>) {
    if (busy || tx.pending) return;
    setBusy(true);
    setIssue(null);
    try {
      await action();
    } catch (e) {
      setIssue(messageOf(e));
    } finally {
      await load();
      setBusy(false);
    }
  }
  const sign = (wallet: string, track: ClubCreatorTrack) =>
    tx.run(async (p, signer) => [
      await grantClubCreatorInstruction(
        p,
        signer,
        new PublicKey(wallet),
        track,
      ),
    ]);
  /** Closes an approved application, waiting for the grant to be indexed. */
  async function close(row: ClubApplication) {
    for (let attempt = 0; ; attempt++) {
      try {
        return await decideClubApplication(row.id, true, notes[row.id] ?? "");
      } catch (e) {
        if (attempt >= 9 || !/not indexed yet/.test(messageOf(e))) throw e;
        await new Promise((done) => setTimeout(done, 2000));
      }
    }
  }
  const approve = (row: ClubApplication) =>
    act(async () => {
      if (row.granted || (await sign(row.wallet, row.track))) await close(row);
    });

  const name = (wallet: string, profile: ClubApplication["profile"]) =>
    profile?.displayName ||
    profile?.username ||
    shortKey(new PublicKey(wallet));
  const label = (track: ClubCreatorTrack) =>
    t(creatorTrackLabel({ [track]: {} }) ?? "Unknown");
  const problem = (text: string | null) =>
    text && (
      <p className="ui-notice" role="alert">
        {t(text)}
      </p>
    );
  const locked = busy || tx.pending;

  if (!INDEXER_ENABLED) return null;
  if (!signedIn)
    return (
      <section className="ui-card">
        <h2 className="ui-h3">{t("Applications")}</h2>
        <p className="club-muted">{t("Sign in to review applications.")}</p>
        {problem(session?.error ?? null)}
        <button
          type="button"
          className="ui-btn ui-btn-primary"
          disabled={!session || session.busy}
          onClick={() => void session?.signIn()}
        >
          {t("Sign in")}
        </button>
      </section>
    );
  return (
    <>
      <section className="ui-card">
        <div className="club-card-head">
          <h2 className="ui-h3">{t("Applications")}</h2>
          {!!apps?.length && <span className="ui-badge">{apps.length}</span>}
        </div>
        {problem(issue)}
        {problem(appsIssue)}
        {!apps && !appsIssue && <p className="club-muted">{t("Loading…")}</p>}
        {apps?.length === 0 && (
          <p className="club-muted">{t("No applications are waiting.")}</p>
        )}
        {apps?.map((row) => (
          <article className="ct-application" key={row.id}>
            <div className="club-badges">
              <span className="ui-badge ui-badge-accent">
                {label(row.track)}
              </span>
              <span className="club-muted">
                {new Date(row.createdAt).toLocaleDateString()}
              </span>
            </div>
            <h3 className="ui-row-title">{row.name}</h3>
            <p className="ct-statement">{row.statement}</p>
            <dl className="club-deposit-facts">
              <div>
                <dt>{t("Wallet")}</dt>
                <dd>
                  <Link href={`/u/${row.wallet}`} title={row.wallet}>
                    {name(row.wallet, row.profile)}
                  </Link>
                </dd>
              </div>
              <div>
                <dt>{t("Link")}</dt>
                <dd>
                  {row.link.startsWith("https://") ? (
                    <a
                      href={row.link}
                      target="_blank"
                      rel="noopener noreferrer nofollow"
                    >
                      {row.link}
                    </a>
                  ) : (
                    row.link
                  )}
                </dd>
              </div>
              <div>
                <dt>{t("Contact")}</dt>
                <dd>{row.contact}</dd>
              </div>
            </dl>
            <label className="ui-field">
              <span>{t("Note to the applicant (optional)")}</span>
              <input
                className="ui-input"
                maxLength={500}
                disabled={locked}
                value={notes[row.id] ?? ""}
                onChange={(e) =>
                  setNotes((n) => ({ ...n, [row.id]: e.target.value }))
                }
              />
            </label>
            <div className="ui-actions">
              <button
                type="button"
                className="ui-btn ui-btn-primary"
                disabled={locked}
                onClick={() => void approve(row)}
              >
                {row.granted ? t("Finish approval") : t("Approve")}
              </button>
              <button
                type="button"
                className="ui-btn club-danger"
                disabled={locked}
                onClick={() =>
                  void act(() =>
                    decideClubApplication(row.id, false, notes[row.id] ?? ""),
                  )
                }
              >
                {t("Reject")}
              </button>
            </div>
          </article>
        ))}
      </section>
      <section className="ui-card">
        <div className="club-card-head">
          <h2 className="ui-h3">{t("Qualified from trading")}</h2>
          {!!wallets?.length && (
            <span className="ui-badge">{wallets.length}</span>
          )}
        </div>
        <p className="club-help">
          {t(
            "Measured automatically. Check for trading between one person's wallets before approving.",
          )}
        </p>
        {problem(walletsIssue)}
        {!wallets && !walletsIssue && (
          <p className="club-muted">{t("Loading…")}</p>
        )}
        {wallets?.length === 0 && (
          <p className="club-muted">{t("No new wallets qualify.")}</p>
        )}
        {wallets?.map((row) => (
          <article className="ct-application" key={row.wallet}>
            <h3 className="ui-row-title">
              <Link href={`/u/${row.wallet}`} title={row.wallet}>
                {name(row.wallet, row.profile)}
              </Link>
            </h3>
            {MEASURED_TRACKS.filter((track) => row[track]).map((track) => (
              <div className="ui-row" key={track}>
                <div>
                  <p className="ui-row-title">{label(track)}</p>
                  <p className="ui-row-meta">
                    {progressSteps(track, row)
                      .map((s) => `${t(s.label)} ${s.value}`)
                      .join(" · ")}
                  </p>
                </div>
                <button
                  type="button"
                  className="ui-btn ui-btn-sm"
                  disabled={locked}
                  onClick={() => void act(() => sign(row.wallet, track))}
                >
                  {t("Approve")}
                </button>
              </div>
            ))}
          </article>
        ))}
      </section>
    </>
  );
}
