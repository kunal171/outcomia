"use client";
/** How a wallet earns the right to open clubs: one illustrated card per track,
 * each opening a popup with its requirements (docs/roadmap.md, club creation
 * tracks). Admins check the rules; the program enforces only the grant. */
import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useAnchorWallet, useConnection } from "@solana/wallet-adapter-react";
import { AppHeader } from "../app-header";
import { useI18n } from "../preferences-provider";
import { getOutcomiaReadProgram } from "../../lib/outcomia";
import {
  CLUBS_ENABLED,
  CLUB_CREATOR_TRACKS,
  creatorTrackLabel,
  readCreatorGrant,
  type ClubCreatorTrack,
} from "../../lib/clubs";
import {
  CLUB_TRACK_GROUPS,
  CLUB_TRACK_POINTS,
  CLUB_TRACKS_LATER,
} from "../../lib/club-tracks";
import { ClubHeroArt, ClubTrackArt } from "./club-track-art";

const info = (track: ClubCreatorTrack) =>
  CLUB_CREATOR_TRACKS.find(([key]) => key === track)!;

export function ClubOwnerTracks() {
  const { t } = useI18n();
  const { connection } = useConnection();
  const wallet = useAnchorWallet()?.publicKey;
  const address = wallet?.toBase58();
  const program = useMemo(
    () => getOutcomiaReadProgram(connection),
    [connection],
  );
  // undefined: not known yet (or the read failed); null: no grant.
  const [grant, setGrant] =
    useState<Awaited<ReturnType<typeof readCreatorGrant>>>();
  const [open, setOpen] = useState<ClubCreatorTrack | null>(null);
  const [failed, setFailed] = useState(false);
  const [copied, setCopied] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    setGrant(undefined);
    setFailed(false);
    setCopied(false);
    if (!wallet || !CLUBS_ENABLED) return;
    let dead = false;
    void readCreatorGrant(program, wallet)
      .then((value) => !dead && setGrant(value))
      .catch(() => !dead && setFailed(true));
    return () => {
      dead = true;
    };
    // The address identifies the wallet; its object changes between renders.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [program, address]);

  useEffect(() => {
    if (open && !dialog.current?.open) dialog.current?.showModal();
  }, [open]);

  async function copy() {
    if (!address) return;
    try {
      await navigator.clipboard.writeText(address);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  // A failed check still offers the address; it never claims "not approved".
  const copyButton = address && (grant === null || failed) && (
    <button
      type="button"
      className="ui-btn ui-btn-primary"
      onClick={() => void copy()}
    >
      <span aria-live="polite">
        {copied ? t("Address copied") : t("Copy my wallet address")}
      </span>
    </button>
  );

  return (
    <div className="app-shell">
      <AppHeader />
      <main className="route-shell club-page ct-page">
        <Link className="club-back" href="/clubs">
          ← {t("Clubs")}
        </Link>
        <header className="ct-hero">
          <div>
            <p className="ui-eyebrow">{t("Open a club")}</p>
            <h1 className="ui-title">{t("Earn your own club")}</h1>
            <p className="ui-lead">
              {t(
                "Clubs are run by people who have proven themselves. Choose the track that fits you.",
              )}
            </p>
            <div className="ui-actions ct-actions">
              {grant ? (
                <>
                  <Link className="ui-btn ui-btn-primary" href="/clubs">
                    {t("Create a club")}
                  </Link>
                  <span className="ui-badge ui-badge-yes">
                    {t("Approved to open clubs: {value0} track.", {
                      value0: t(creatorTrackLabel(grant.track) ?? "Unknown"),
                    })}
                  </span>
                </>
              ) : (
                copyButton
              )}
            </div>
          </div>
          <ClubHeroArt />
        </header>

        {CLUB_TRACK_GROUPS.map((group) => (
          <section className="ui-section" key={group.title}>
            <div className="ui-section-head">
              <h2>{t(group.title)}</h2>
            </div>
            <div className="ct-grid">
              {group.tracks.map((track, i) => (
                <button
                  type="button"
                  key={track}
                  className="ct-card"
                  data-track={track}
                  aria-haspopup="dialog"
                  style={{ animationDelay: `${i * 80}ms` }}
                  onClick={() => setOpen(track)}
                >
                  <span className="ct-stage">
                    <ClubTrackArt track={track} />
                  </span>
                  <span className="ct-body">
                    <span className="ct-name">
                      {t(info(track)[1])}
                      {CLUB_TRACKS_LATER.includes(track) && (
                        <span className="ui-badge">{t("Not open yet")}</span>
                      )}
                    </span>
                    <span className="ct-rule">{t(info(track)[2])}</span>
                    <span className="ct-more">
                      {t("See requirements")} <span aria-hidden="true">→</span>
                    </span>
                  </span>
                </button>
              ))}
            </div>
          </section>
        ))}

        <dialog
          ref={dialog}
          className="ct-dialog"
          data-track={open ?? undefined}
          aria-labelledby="ct-dialog-title"
          onClose={() => setOpen(null)}
          onClick={(e) =>
            e.target === e.currentTarget && e.currentTarget.close()
          }
        >
          {open && (
            <div className="ct-dialog-body">
              <div className="ct-stage">
                <ClubTrackArt track={open} />
                <button
                  type="button"
                  className="ct-close"
                  aria-label={t("Close")}
                  onClick={() => dialog.current?.close()}
                >
                  ×
                </button>
              </div>
              <div className="ct-dialog-text">
                <h2 id="ct-dialog-title" className="ui-h2">
                  {t(info(open)[1])}
                </h2>
                <ul className="ct-points">
                  {CLUB_TRACK_POINTS[open].map((point) => (
                    <li key={point}>{t(point)}</li>
                  ))}
                </ul>
                <p className="ui-notice">
                  {CLUB_TRACKS_LATER.includes(open)
                    ? t(
                        "This track is planned. You cannot lock a stake in the app yet.",
                      )
                    : t(
                        "Meet every requirement, then send your wallet address to an Outcomia admin for review.",
                      )}
                </p>
                {!CLUB_TRACKS_LATER.includes(open) && copyButton}
              </div>
            </div>
          )}
        </dialog>
      </main>
    </div>
  );
}
