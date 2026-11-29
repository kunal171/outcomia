"use client";
/** Inside a track's popup: live progress for tracks measured from trade
 * history, or the application form for tracks an admin reviews. */
import { useEffect, useState, type FormEvent } from "react";
import { useI18n } from "../preferences-provider";
import { useWalletSession } from "../wallet-session-provider";
import { INDEXER_ENABLED } from "../../lib/graphql/client";
import { creatorTrackLabel, type ClubCreatorTrack } from "../../lib/clubs";
import {
  isMeasured,
  isReviewed,
  myClubApplications,
  myClubProgress,
  progressSteps,
  submitClubApplication,
  withdrawClubApplication,
  type ApplicationDraft,
  type ClubApplication,
  type ClubProgress,
  type MeasuredTrack,
  type ReviewedTrack,
} from "../../lib/graphql/club-applications";

const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function ClubTrackApply({
  track,
  address,
}: {
  track: ClubCreatorTrack;
  address: string | undefined;
}) {
  const { t } = useI18n();
  const session = useWalletSession();
  if (!isMeasured(track) && !isReviewed(track))
    return <p className="ui-notice">{t("This track is not open yet.")}</p>;
  if (!INDEXER_ENABLED)
    return (
      <p className="ui-notice" role="status">
        {t("Applications are not available in this app configuration.")}
      </p>
    );
  // Only a session for the connected wallet may read or apply.
  if (!address || session?.user?.wallet !== address)
    return (
      <div className="ct-apply">
        <p className="ui-notice">
          {isMeasured(track)
            ? t("Sign in to see your progress.")
            : t("Sign in to apply.")}
        </p>
        {session?.error && (
          <p className="ui-notice" role="alert">
            {t(session.error)}
          </p>
        )}
        <button
          type="button"
          className="ui-btn ui-btn-primary"
          disabled={!session || session.busy}
          onClick={() => void session?.signIn()}
        >
          {t("Sign in")}
        </button>
      </div>
    );
  return isMeasured(track) ? (
    <Progress key={address} track={track} />
  ) : (
    <Application key={`${address}:${track}`} track={track} />
  );
}

function Progress({ track }: { track: MeasuredTrack }) {
  const { t } = useI18n();
  const [data, setData] = useState<ClubProgress | null>();
  const [issue, setIssue] = useState<string | null>(null);
  useEffect(() => {
    let dead = false;
    myClubProgress()
      .then((value) => !dead && setData(value))
      .catch((e) => !dead && setIssue(messageOf(e)));
    return () => {
      dead = true;
    };
  }, []);
  if (issue)
    return (
      <p className="ui-notice" role="alert">
        {t(issue)}
      </p>
    );
  if (data === undefined) return <p className="club-muted">{t("Loading…")}</p>;
  if (data === null)
    return (
      <p className="ui-notice">
        {t("No trades yet. Your progress appears after your first trade.")}
      </p>
    );
  return (
    <div className="ct-apply">
      <dl className="ct-progress">
        {progressSteps(track, data).map((step) => (
          <div key={step.label} data-done={step.done}>
            <dt>{t(step.label)}</dt>
            <dd className="ui-num">
              {step.value} / {step.goal}
              <span className="ct-state">
                {step.done ? t("Met") : t("Not met")}
              </span>
            </dd>
          </div>
        ))}
      </dl>
      <p className="ui-notice" role="status">
        {data[track]
          ? t("You qualify. Your wallet is in the admins' approval list.")
          : t(
              "Keep trading. You are added to the approval list automatically when you qualify.",
            )}
      </p>
    </div>
  );
}

const EMPTY: ApplicationDraft = {
  name: "",
  link: "",
  statement: "",
  contact: "",
};

function Application({ track }: { track: ReviewedTrack }) {
  const { t } = useI18n();
  const [rows, setRows] = useState<ClubApplication[] | null>(null);
  const [draft, setDraft] = useState(EMPTY);
  const [busy, setBusy] = useState(false);
  const [issue, setIssue] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let dead = false;
    myClubApplications()
      .then((value) => !dead && setRows(value))
      .catch((e) => !dead && setIssue(messageOf(e)));
    return () => {
      dead = true;
    };
  }, [revision]);

  async function run(action: () => Promise<unknown>) {
    if (busy) return;
    setBusy(true);
    setIssue(null);
    try {
      await action();
    } catch (e) {
      setIssue(messageOf(e));
    } finally {
      // A timed-out request may still have been saved.
      setRevision((v) => v + 1);
      setBusy(false);
    }
  }
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void run(() => submitClubApplication(track, draft));
  };
  const problem = issue && (
    <p className="ui-notice" role="alert">
      {t(issue)}
    </p>
  );
  if (!rows) return problem || <p className="club-muted">{t("Loading…")}</p>;

  const pending = rows.find((row) => row.status === "pending");
  if (pending)
    return (
      <div className="ct-apply">
        <p className="ui-notice" role="status">
          {t("Your {value0} application is in review.", {
            value0: t(creatorTrackLabel({ [pending.track]: {} }) ?? "Unknown"),
          })}
        </p>
        {problem}
        <button
          type="button"
          className="ui-btn"
          disabled={busy}
          onClick={() => void run(withdrawClubApplication)}
        >
          {t("Withdraw application")}
        </button>
      </div>
    );
  const last = rows.find((row) => row.track === track);
  const field = (name: keyof ApplicationDraft) => ({
    className: "ui-input",
    required: true,
    disabled: busy,
    value: draft[name],
    onChange: (e: { target: { value: string } }) =>
      setDraft((d) => ({ ...d, [name]: e.target.value })),
  });
  return (
    <form className="ct-apply" onSubmit={submit}>
      {last?.status === "rejected" && (
        <p className="ui-notice">
          {t("Your last application was not accepted.")}
          {last.note && <> {last.note}</>}
        </p>
      )}
      <label className="ui-field">
        <span>
          {track === "official"
            ? t("Organization name")
            : track === "event"
              ? t("Event name")
              : t("Your name")}
        </span>
        <input {...field("name")} minLength={2} maxLength={80} />
      </label>
      <label className="ui-field">
        <span>
          {track === "official"
            ? t("Official website or social page")
            : track === "graduatedMember"
              ? t("Link to your club")
              : track === "event"
                ? t("Event website")
                : t("Link to your profile")}
        </span>
        <input
          {...field("link")}
          type="url"
          pattern="https://.+"
          placeholder="https://"
          maxLength={200}
        />
      </label>
      <label className="ui-field">
        <span>
          {track === "vouched"
            ? t("Your vouchers' wallets, and why you want a club")
            : track === "graduatedMember"
              ? t("Who endorses you, and why you want a club")
              : track === "event"
                ? t("Dates, and what the club is for")
                : track === "creator"
                  ? t("Your audience, and why you want a club")
                  : t("How we can verify you, and why you want a club")}
        </span>
        <textarea
          {...field("statement")}
          rows={4}
          minLength={20}
          maxLength={1000}
        />
      </label>
      <label className="ui-field">
        <span>{t("Email, Telegram or Discord")}</span>
        <input {...field("contact")} minLength={3} maxLength={120} />
      </label>
      <p className="club-help">
        {t("Only Outcomia admins see your application and contact details.")}
      </p>
      {problem}
      <button type="submit" className="ui-btn ui-btn-primary" disabled={busy}>
        {busy ? t("Sending…") : t("Send application")}
      </button>
    </form>
  );
}
