"use client";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { useI18n } from "../preferences-provider";
import { useWalletSession } from "../wallet-session-provider";
import { INDEXER_ENABLED, IndexerUnavailableError } from "../../lib/graphql/client";
import {
  getMyProfile,
  updateProfile,
  type ProfileInput,
} from "../../lib/graphql/social";
import { walletHue, WalletAvatar } from "./social-ui";
import { PROFILE_LINKS } from "./profile-links";
import type { Profile } from "../../lib/graphql/social";
import type { WalletUser } from "../../lib/auth/client";

/** Form values for every social link, empty when unset. */
function linkValues(p: Profile | null | undefined) {
  return Object.fromEntries(
    PROFILE_LINKS.map((l) => [l.key, p?.[l.key] ?? ""]),
  ) as Pick<ProfileInput, (typeof PROFILE_LINKS)[number]["key"]>;
}

// A snapshot belongs to the current verified browser session object. A new
// sign-in cannot reuse it, and the browser never persists it to disk.
const recentEditorProfiles = new WeakMap<WalletUser, { profile: Profile; at: number }>();
const EDITOR_SNAPSHOT_MS = 15 * 60_000;

function formValues(profile: Profile | null, wallet: string): ProfileInput {
  return {
    username: profile?.username ?? "",
    displayName: profile?.displayName ?? "",
    bio: profile?.bio ?? "",
    avatarHue: profile?.avatarHue ?? walletHue(wallet),
    showOnLeaderboards: profile?.showOnLeaderboards ?? true,
    location: profile?.location ?? "",
    ...linkValues(profile),
  };
}

/** `/u/<id>/edit` card: create or edit the signed-in user's public profile,
 * whether they signed in with a Solana wallet or a Canton party. */
export function ProfileEditor({ user }: { user: WalletUser }) {
  const { t } = useI18n();
  const session = useWalletSession();
  const signedIn = session?.user?.id === user.id;
  // The avatar and lookup key: the Solana wallet, else the first Canton party.
  const party = user.parties[0] ?? "";
  const wallet = user.wallet ?? (party || user.id);
  const [form, setForm] = useState<ProfileInput | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [exists, setExists] = useState(false);
  const [pending, setPending] = useState(false);
  const [issue, setIssue] = useState<string | null>(null);

  const [revision, setRevision] = useState(0);
  const [verified, setVerified] = useState(false);
  const liveUser = useRef(user);
  liveUser.current = user;
  const formLocked = pending || !verified;
  const reload = () => setRevision((n) => n + 1);
  useEffect(() => {
    if (!INDEXER_ENABLED || !signedIn) return;
    const controller = new AbortController();
    let retry: ReturnType<typeof setTimeout> | undefined;
    const account = liveUser.current;
    const cached = recentEditorProfiles.get(account);
    const previous = cached && Date.now() - cached.at < EDITOR_SNAPSHOT_MS ? cached.profile : null;
    setVerified(false);
    setForm(previous ? formValues(previous, wallet) : null);
    setExists(!!previous);
    setSaved(previous?.username ?? null);
    setIssue(null);

    // Show remembered fields while offline. Require a current authenticated
    // read before editing so an old form cannot overwrite a newer profile.
    function load(attempt: number) {
      void getMyProfile(controller.signal).then((p) => {
        if (controller.signal.aborted) return;
        if (p) recentEditorProfiles.set(account, { profile: p, at: Date.now() });
        else recentEditorProfiles.delete(account);
        setExists(!!p);
        setSaved(p?.username ?? null);
        setForm(formValues(p, wallet));
        setVerified(true);
      }).catch((cause) => {
        if (controller.signal.aborted) return;
        if (cause instanceof IndexerUnavailableError && attempt < 2) {
          retry = setTimeout(() => load(attempt + 1), (attempt + 1) * 1_000);
          return;
        }
        setIssue("Profiles are unavailable right now. Try again shortly.");
      });
    }

    load(0);
    return () => {
      controller.abort();
      clearTimeout(retry);
    };
  }, [user.id, wallet, signedIn, revision]);

  if (!INDEXER_ENABLED) return null;
  const set = <K extends keyof ProfileInput>(key: K, value: ProfileInput[K]) =>
    setForm((f) => (f ? { ...f, [key]: value } : f));

  async function save() {
    if (!form || formLocked || !signedIn) return;
    setPending(true);
    setIssue(null);
    try {
      const profile = await updateProfile({
        ...form,
        location: form.location?.trim() || null,
        ...Object.fromEntries(
          PROFILE_LINKS.map((l) => [l.key, form[l.key]?.trim() || null]),
        ),
      });
      recentEditorProfiles.set(user, { profile, at: Date.now() });
      setExists(true);
      setSaved(profile.username);
      setForm({
        ...form,
        username: profile.username,
        location: profile.location ?? "",
        ...linkValues(profile),
      });
    } catch (cause) {
      setIssue(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setPending(false);
    }
  }

  return (
    <section className="admin-card profile-editor">
      <h1>
        {exists ? t("Your public profile") : t("Create your public profile")}
      </h1>
      {!form ? (
        issue ? (
          <div>
            <p role="alert">{t(issue)}</p>
            <button className="ui-btn" type="button" onClick={reload}>
              {t("Refresh")}
            </button>
          </div>
        ) : <p role="status">{t("Loading…")}</p>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <div className="profile-editor-preview">
            <WalletAvatar wallet={wallet} hue={form.avatarHue} size={64} />
            <div>
              <strong>
                {form.displayName ||
                  (form.username ? `@${form.username}` : t("Your name"))}
              </strong>
              {saved && (
                <Link href={`/u/${saved}`}>{t("View public profile →")}</Link>
              )}
            </div>
          </div>
          <label>
            {t("Username")}
            <input
              value={form.username}
              onChange={(e) => set("username", e.target.value.toLowerCase())}
              placeholder="satoshi_n"
              maxLength={20}
              pattern="[a-z0-9_]{3,20}"
              required
              disabled={formLocked}
            />
            <small>
              {t(
                "3–20 characters: letters, numbers and _. Your profile lives at /u/username.",
              )}
            </small>
          </label>
          <label>
            {t("Display name")}
            <input
              value={form.displayName}
              onChange={(e) => set("displayName", e.target.value)}
              maxLength={40}
              disabled={formLocked}
            />
          </label>
          <label>
            {t("Bio")}
            <textarea
              value={form.bio}
              onChange={(e) => set("bio", e.target.value)}
              maxLength={280}
              rows={3}
              disabled={formLocked}
            />
          </label>
          <label>
            {t("Avatar colour")}
            <input
              type="range"
              min={0}
              max={359}
              value={form.avatarHue}
              onChange={(e) => set("avatarHue", Number(e.target.value))}
              disabled={formLocked}
            />
          </label>
          <label>
            {t("Location (optional)")}
            <input
              value={form.location ?? ""}
              onChange={(e) => set("location", e.target.value)}
              placeholder={t("City or country")}
              maxLength={40}
              disabled={formLocked}
            />
          </label>
          <fieldset className="profile-editor-links">
            <legend>{t("Links (optional)")}</legend>
            <small>
              {t("Paste a profile link or type the handle; both work.")}
            </small>
            {PROFILE_LINKS.map((l) => (
              <label key={l.key}>
                {t(l.label)}
                <input
                  value={form[l.key] ?? ""}
                  onChange={(e) => set(l.key, e.target.value)}
                  placeholder={l.placeholder}
                  maxLength={
                    l.key === "website" || l.key === "linkedin" ? 140 : 60
                  }
                  disabled={formLocked}
                />
              </label>
            ))}
          </fieldset>
          <label className="profile-editor-check">
            <input
              type="checkbox"
              checked={form.showOnLeaderboards}
              onChange={(e) => set("showOnLeaderboards", e.target.checked)}
              disabled={formLocked}
            />
            {t("Show me on leaderboards")}
          </label>
          {issue && <p role="alert">{t(issue)}</p>}
          {!verified && (issue ? (
            <button className="ui-btn" type="button" onClick={reload}>{t("Refresh")}</button>
          ) : <p role="status">{t("Loading…")}</p>)}
          {signedIn ? (
            <button type="submit" className="ui-btn" disabled={formLocked}>
              {pending
                ? t("Saving…")
                : exists
                  ? t("Save profile")
                  : t("Create profile")}
            </button>
          ) : (
            <button
              type="button"
              className="ui-btn"
              disabled={!session || session.busy}
              onClick={() => void session?.signIn()}
            >
              {session?.busy
                ? t("Signing in…")
                : t("Sign in with your wallet to save")}
            </button>
          )}
          <small className="profile-editor-note">
            {t(
              "Profiles are public. Your trades are public on-chain either way; the profile only adds a name.",
            )}
          </small>
        </form>
      )}
    </section>
  );
}
