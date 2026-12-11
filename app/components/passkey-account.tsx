"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { useWallet } from "@solana/wallet-adapter-react";
import { callWalletAuth, type WalletUser } from "../lib/auth/client";
import { linkBrowserWallet, registerPasskey, signInWithPasskey } from "../lib/auth/passkey";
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

  return (
    <section className="access-card passkey-access">
      <h1>Wallet access</h1>
      {profile === undefined && !error && <p role="status">Checking your sign-in…</p>}
      {profile === null && <Link href="/sign-in/passkey">Continue with a passkey</Link>}
      {profile && (
        <>
          <p>Passkey {profile.hasPasskey ? "added" : "available to add"}</p>
          {profile.wallet && <p>Browser wallet <code>{profile.wallet}</code></p>}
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

type WalletStatus =
  | { status: "no_passkey" | "unsupported_passkey" | "not_enrolled" }
  | { status: "ready"; authority: string; falconEnabled: boolean };

/** Displays the address only after the indexer verifies the finalized config. */
function MobileWallet() {
  const [wallet, setWallet] = useState<WalletStatus>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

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

  return (
    <section className="passkey-mobile-wallet" aria-label="Mobile wallet">
      <h2>Mobile wallet</h2>
      {failed ? (
        <>
          <p role="alert">Couldn’t verify your mobile wallet.</p>
          <button type="button" className="text-button" onClick={() => {
            setFailed(false);
            setWallet(undefined);
            setAttempt((value) => value + 1);
          }}>Try again</button>
        </>
      ) : (
        <div role="status">
          {!wallet && <p>Checking your mobile wallet…</p>}
          {wallet?.status === "no_passkey" && <p>Add a passkey to use a mobile wallet.</p>}
          {wallet?.status === "unsupported_passkey" && <p>This passkey can sign in. Mobile wallets require a P-256 passkey.</p>}
          {wallet?.status === "not_enrolled" && <p>Your mobile wallet hasn’t been set up yet.</p>}
          {wallet?.status === "ready" && (
            <>
              <p><code>{wallet.authority}</code></p>
              <p>{wallet.falconEnabled ? "Passkey and Falcon-512" : "Passkey authorization"}</p>
            </>
          )}
        </div>
      )}
    </section>
  );
}
