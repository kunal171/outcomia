"use client";

import Link from "next/link";
import { clearMobileTradingKey } from "../lib/smart-wallet/session-key";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { useWallet } from "@solana/wallet-adapter-react";
import { callWalletAuth, type WalletUser } from "../lib/auth/client";
import { linkBrowserWallet, registerPasskey, signInWithPasskey } from "../lib/auth/passkey";
import { enrollMobileWallet, type WalletStatus } from "../lib/smart-wallet/enrollment";
import { MobileWalletFunding } from "./mobile-wallet-funding";
import { useI18n } from "./preferences-provider";
import { useNetworkWallet } from "./network-wallet-provider";
import { useWalletSession } from "./wallet-session-provider";

export function PasskeySignIn() {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  async function authenticate(action: "signIn" | "register") {
    setPending(true);
    setError(undefined);
    try {
      await (action === "signIn" ? signInWithPasskey() : registerPasskey());
      router.replace("/wallet/access");
    } catch (cause) {
      setError(passkeyError(cause));
    } finally {
      setPending(false);
    }
  }
  return (
    <section className="access-card passkey-access">
      <h1>Continue with a passkey</h1>
      <p>Use your screen lock to confirm. On a computer, choose your phone in the passkey prompt to scan a QR code.</p>
      <div className="passkey-actions">
        <button type="button" className="admin-action-button" disabled={pending}
          onClick={() => void authenticate("signIn")}>Sign in with a passkey</button>
        <button type="button" className="admin-action-button" disabled={pending}
          onClick={() => void authenticate("register")}>Create an account</button>
      </div>
      {pending && <p role="status">Waiting for passkey approval…</p>}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}

function passkeyError(cause: unknown) {
  if (cause instanceof Error && ["NotAllowedError", "AbortError"].includes(cause.name))
    return "Passkey approval was canceled or timed out. Try again when ready.";
  return cause instanceof Error ? cause.message : "Unable to complete the request.";
}

/** Manages login credentials separately from the connected transaction signer. */
export function WalletAccess() {
  const { t } = useI18n();
  const { publicKey, signMessage } = useWallet();
  const { openPicker } = useNetworkWallet();
  const walletSession = useWalletSession();
  const address = publicKey?.toBase58();
  const [profile, setProfile] = useState<WalletUser | null>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  useEffect(() => {
    const request = new AbortController();
    void callWalletAuth<WalletUser | null>("me", undefined, request.signal)
      .then((user) => { if (!request.signal.aborted) setProfile(user); })
      .catch((cause) => { if (!request.signal.aborted) setError(passkeyError(cause)); });
    return () => request.abort();
  }, [address, walletSession?.user?.id, walletSession?.user?.signedInWith]);

  async function change(action: () => Promise<WalletUser | null>) {
    setPending(true);
    setError(undefined);
    try {
      const changed = await action();
      setProfile(changed);
      walletSession?.setUser(changed);
    } catch (cause) {
      setError(passkeyError(cause));
    } finally {
      setPending(false);
    }
  }

  const canEnter = profile && (
    (profile.hasPasskey && profile.signedInWith === "passkey" &&
      process.env.NEXT_PUBLIC_SMART_WALLETS_ENABLED === "true") ||
    (!!address && profile.wallet === address)
  );
  return (
    <section className="access-card passkey-access">
      <h1>Wallet access</h1>
      {profile === undefined && !error && <p role="status">Checking your sign-in…</p>}
      {profile === null && (
        <div className="passkey-actions">
          <Link className="ui-btn ui-btn-primary" href="/sign-in/passkey">
            {t("Continue with a passkey")}
          </Link>
        </div>
      )}
      {profile && (
        <>
          <p>Passkey {profile.hasPasskey ? "added" : "available to add"}</p>
          {profile.wallet && <p>Browser wallet <code>{profile.wallet}</code></p>}
          {canEnter && (
            <div className="passkey-actions">
              <Link className="ui-btn ui-btn-primary" href="/predictions">
                {t("Enter app")}
              </Link>
            </div>
          )}
          {process.env.NEXT_PUBLIC_SMART_WALLETS_ENABLED === "true" && profile.hasPasskey && (
            <MobileWallet key={profile.id} />
          )}
          {!profile.hasPasskey && profile.wallet === address && signMessage && (
            <button type="button" className="admin-action-button" disabled={pending}
              onClick={() => void change(async () => {
                await registerPasskey(signMessage);
                return callWalletAuth<WalletUser>("me");
              })}>Add a passkey</button>
          )}
          {profile.signedInWith === "passkey" && !profile.wallet && (
            address && signMessage ? (
              <button type="button" className="admin-action-button" disabled={pending}
                onClick={() => void change(async () => {
                  await linkBrowserWallet(address, signMessage);
                  return callWalletAuth<WalletUser>("me");
                })}>Link this browser wallet</button>
            ) : (
              <button type="button" className="admin-action-button" disabled={pending}
                onClick={() => openPicker("solana")}>Connect a browser wallet</button>
            )
          )}
          <button type="button" className="text-button passkey-signout" disabled={pending}
            onClick={() => void change(async () => {
              clearMobileTradingKey();
              await callWalletAuth<void>("logout", {});
              return null;
            })}>Sign out</button>
        </>
      )}
      {pending && <p role="status">Waiting for approval…</p>}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}

/** Displays the address only after the indexer verifies the finalized config. */
function MobileWallet() {
  const [wallet, setWallet] = useState<WalletStatus>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [enrolling, setEnrolling] = useState(false);
  const [enrollmentError, setEnrollmentError] = useState<string>();

  function checkAgain() {
    setFailed(false);
    setAttempt((value) => value + 1);
  }

  async function createWallet() {
    setEnrolling(true);
    setEnrollmentError(undefined);
    try {
      setWallet(await enrollMobileWallet());
    } catch (cause) {
      // Reconcile with the indexer in case the RPC sent the transaction before a timeout.
      setEnrollmentError(passkeyError(cause));
      checkAgain();
    } finally {
      setEnrolling(false);
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    void callWalletAuth<WalletStatus>("smart-wallet", undefined, controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) setWallet(result);
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      });
    return () => controller.abort();
  }, [attempt]);

  useEffect(() => {
    if (wallet?.status !== "pending" || failed) return;
    const timer = setTimeout(() => setAttempt((value) => value + 1), 4_000);
    return () => clearTimeout(timer);
  }, [attempt, failed, wallet]);

  return (
    <section className="passkey-mobile-wallet" aria-label="Mobile wallet">
      <h2>Mobile wallet</h2>
      {failed ? (
        <>
          <p role="alert">Couldn’t verify your mobile wallet.</p>
          <button type="button" className="text-button" onClick={checkAgain}>Try again</button>
        </>
      ) : (
        <div role="status">
          {!wallet && <p>Checking your mobile wallet…</p>}
          {wallet?.status === "no_passkey" && <p>Add a passkey to use a mobile wallet.</p>}
          {wallet?.status === "unsupported_passkey" && <p>This passkey can sign in. Mobile wallets require a P-256 passkey.</p>}
          {wallet?.status === "not_enrolled" && <p>Your mobile wallet hasn’t been set up yet.</p>}
          {wallet?.status === "enrollment_available" && (
            <>
              <button type="button" className="admin-action-button" disabled={enrolling}
                onClick={() => void createWallet()}>Create mobile wallet</button>
              {enrolling && <p>Confirm with your passkey.</p>}
            </>
          )}
          {wallet?.status === "pending" && <p>Waiting for Solana to finalize your wallet…</p>}
          {wallet?.status === "ready" && (
            <>
              <p>Wallet address <code>{wallet.authority}</code></p>
              <p>{wallet.falconEnabled ? "Passkey and Falcon-512" : "Passkey authorization"}</p>
            </>
          )}
        </div>
      )}
      {!failed && wallet?.status === "ready" && (
        <MobileWalletFunding key={wallet.authority} address={wallet.authority} />
      )}
      {enrollmentError && wallet?.status === "enrollment_available" && <p role="alert">{enrollmentError}</p>}
    </section>
  );
}
