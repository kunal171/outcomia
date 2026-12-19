"use client";
import { AppHeader } from "../../components/app-header";
import { ProfileEditor } from "../../components/social/profile-editor";
import { useWalletSession } from "../../components/wallet-session-provider";
import { useI18n } from "../../components/preferences-provider";

/** A passkey-only account has no public lookup key before choosing a username. */
export default function MyProfile() {
  const user = useWalletSession()?.user;
  const { t } = useI18n();
  return (
    <div className="app-shell">
      <AppHeader />
      <main className="route-shell profile-page">
        {user ? (
          <ProfileEditor key={user.id} user={user} />
        ) : (
          <p role="status">{t("Sign in to edit your profile.")}</p>
        )}
      </main>
    </div>
  );
}
