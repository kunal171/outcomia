"use client";
import { CANTON_ENABLED } from "../lib/canton-enabled";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useWallet } from "@solana/wallet-adapter-react";
import { usePathname } from "next/navigation";
import { usesLiveIndexer } from "../lib/routes";
import { ReadSourceStatus } from "./read-source-status";
import { useIndexerStream } from "./use-indexer-updates";
import {
  INDEXER_ENABLED,
  IndexerUnavailableError,
} from "../lib/graphql/client";
import {
  callWalletAuth as call,
  type WalletUser as User,
} from "../lib/auth/client";
import { clearMobileTradingKey } from "../lib/smart-wallet/session-key";
type Session = {
  user: User | null;
  restoring: boolean;
  busy: boolean;
  error: string | null;
  deferred: boolean;
  signIn: () => Promise<void>;
  /** Adopts a user returned by a Canton sign-in, link or unlink. */
  setUser: (user: User | null) => void;
  /** Adds the connected Solana wallet to a Canton-only user, by signature. */
  linkSolana: () => Promise<void>;
};
const Context = createContext<Session | null>(null);
/** A wallet connection permits reads/trades; the login signature owns a profile. */
export function WalletSessionProvider({
  children,
  passkeyOnly = false,
}: {
  children: ReactNode;
  passkeyOnly?: boolean;
}) {
  const { publicKey, signMessage } = useWallet();
  const address = passkeyOnly ? "" : publicKey?.toBase58() ?? "";
  const [restoring, setRestoring] = useState(passkeyOnly);
  const live = useRef(address);
  live.current = address;
  const previous = useRef(address),
    generation = useRef(0),
    controller = useRef<AbortController | null>(null);
  const logout = useRef<Promise<unknown>>(Promise.resolve());
  const signer = useRef(signMessage);
  signer.current = signMessage;
  const [user, setUser] = useState<User | null>(null),
    [deferred, setDeferred] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState<string | null>(null);
  const pathname = usePathname();
  useIndexerStream(address, usesLiveIndexer(pathname) && (!passkeyOnly || !!user));
  // Refresh on return to the tab without extending idle sessions on a timer.
  useEffect(() => {
    if (!passkeyOnly || !user) return;
    const request = new AbortController();
    const refresh = async () => {
      if (document.visibilityState !== "visible") return;
      try {
        const current = await call<User | null>("me", undefined, request.signal);
        if (!request.signal.aborted)
          setUser(current?.signedInWith === "passkey" && current.hasPasskey ? current : null);
      } catch {
        // Temporary network errors do not establish that the session ended.
      }
    };
    document.addEventListener("visibilitychange", refresh);
    return () => {
      request.abort();
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [passkeyOnly, user]);
  const previousProfile = useRef<string>(undefined);
  useEffect(() => {
    if (previousProfile.current && previousProfile.current !== user?.id) clearMobileTradingKey();
    previousProfile.current = user?.id;
  }, [user?.id]);
  const signIn = useCallback(async () => {
    if (!INDEXER_ENABLED || !address) return;
    const current = ++generation.current;
    controller.current?.abort();
    const request = new AbortController();
    controller.current = request;
    const assertCurrent = () => {
      if (
        request.signal.aborted ||
        live.current !== address ||
        generation.current !== current
      )
        throw new Error("Wallet changed during sign-in");
    };
    setBusy(true);
    setDeferred(false);
    setError(null);
    try {
      await logout.current;
      assertCurrent();
      const session = await call<User | null>("me", undefined, request.signal);
      assertCurrent();
      // A Canton-only session stays; the profile page offers to link this wallet.
      if (session && (
        session.wallet === address ||
        session.signedInWith === "passkey" ||
        (CANTON_ENABLED && session.wallet === null)
      )) {
        setUser(session);
        return;
      }
      if (session) {
        await call("logout", {}, request.signal);
        assertCurrent();
      }
      if (!signer.current)
        throw new Error(
          "This wallet does not support message signing. Indexed public data remains available.",
        );
      const challenge = await call<{ nonce: string; message: string }>(
        "challenge",
        { wallet: address },
        request.signal,
      );
      assertCurrent();
      const signature = await signer.current(
        new TextEncoder().encode(challenge.message),
      );
      assertCurrent();
      const encoded = btoa(String.fromCharCode(...signature));
      const signed = await call<User>(
        "verify",
        { wallet: address, nonce: challenge.nonce, signature: encoded },
        request.signal,
      );
      assertCurrent();
      if (signed.wallet !== address)
        throw new Error("Signed-in wallet mismatch");
      setUser(signed);
      window.dispatchEvent(new CustomEvent("outcomia:indexed-update"));
    } catch (cause) {
      if (
        !request.signal.aborted &&
        live.current === address &&
        generation.current === current
      ) {
        if (cause instanceof IndexerUnavailableError) {
          setDeferred(true);
          setError(
            "Your wallet is connected. You can deposit and trade; profile verification can wait. Finalized on-chain activity will register your wallet when the indexer recovers.",
          );
        } else {
          setError(
            cause instanceof Error ? cause.message : "Wallet sign-in failed",
          );
        }
      }
    } finally {
      if (generation.current === current) setBusy(false);
    }
  }, [address]);
  const linkSolana = useCallback(async () => {
    if (!INDEXER_ENABLED || !address || !signer.current) return;
    setBusy(true);
    setError(null);
    try {
      const challenge = await call<{ nonce: string; message: string }>(
        "challenge",
        { wallet: address },
      );
      const signature = await signer.current(
        new TextEncoder().encode(challenge.message),
      );
      if (live.current !== address) throw new Error("Wallet changed");
      const linked = await call<User>("solana/link", {
        wallet: address,
        nonce: challenge.nonce,
        signature: btoa(String.fromCharCode(...signature)),
      });
      setUser(linked);
      window.dispatchEvent(new CustomEvent("outcomia:indexed-update"));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Linking failed");
    } finally {
      setBusy(false);
    }
  }, [address]);
  useEffect(() => {
    setUser(null);
    setDeferred(false);
    setError(null);
    setBusy(false);
    if (!INDEXER_ENABLED) return;
    if (previous.current && previous.current !== address)
      logout.current = call("logout", {}).catch(() => {});
    previous.current = address;
    // A browser wallet signature session requires the connected wallet.
    if (!address) {
      const request = new AbortController();
      void logout.current
        .then(() => call<User | null>("me", undefined, request.signal))
        .then((session) => {
          if (
            !request.signal.aborted &&
            live.current === "" &&
            ((session?.signedInWith === "passkey" && session.hasPasskey) ||
              (!passkeyOnly && CANTON_ENABLED && session?.signedInWith === "canton"))
          )
            setUser(session);
        })
        .catch(() => {})
        .finally(() => { if (!request.signal.aborted) setRestoring(false); });
      return () => request.abort();
    }
    // Defer the attempt so Strict Mode's discarded effect never opens a wallet prompt.
    const timer = address
      ? setTimeout(() => {
          void signIn();
        }, 0)
      : null;
    return () => {
      if (timer) clearTimeout(timer);
      generation.current++;
      controller.current?.abort();
    };
  }, [address, signIn, passkeyOnly]);
  useEffect(() => {
    if (!INDEXER_ENABLED || !address || !deferred) return;
    const recovery = new AbortController();
    let checking = false;
    const timer = setInterval(() => {
      if (checking) return;
      checking = true;
      void call<User | null>("me", undefined, recovery.signal)
        .then((session) => {
          if (recovery.signal.aborted || live.current !== address) return;
          if (session?.wallet === address) setUser(session);
          setDeferred(false);
          setError(null);
        })
        .catch(() => {
          /* Connected-wallet access remains available during recovery. */
        })
        .finally(() => {
          checking = false;
        });
    }, 15000);
    return () => {
      recovery.abort();
      clearInterval(timer);
    };
  }, [address, deferred]);
  return (
    <Context.Provider
      value={{
        // A session belongs to the connected Solana wallet, or came from a
        // Canton sign-in (no Solana wallet connected, or none linked yet).
        user:
          user &&
          (user.wallet === address ||
            user.wallet === null ||
            (!address && (user.signedInWith === "canton" || user.signedInWith === "passkey")))
            ? user
            : null,
        restoring,
        busy,
        error,
        deferred,
        signIn,
        setUser,
        linkSolana,
      }}
    >
      {children}
    </Context.Provider>
  );
}
export function WalletSessionStatus() {
  const session = useContext(Context);
  if (!INDEXER_ENABLED || !session) return null;
  // One compact row: status (with the data source under it), an optional
  // Sign in button and, after a failed attempt, a "!" chip whose message
  // opens on click instead of floating over the page.
  return (
    <div className="wallet-session-status">
      <div className="wss-state">
        <span
          className={session.user ? "wss-label wss-signed" : "wss-label"}
          title={
            session.user
              ? "Wallet ownership verified"
              : "Your wallet can deposit and trade without a website session"
          }
        >
          <i aria-hidden="true" />
          {session.user ? "Signed in" : "Wallet connected"}
        </span>
        <ReadSourceStatus />
      </div>
      {!session.user && (
        <button
          type="button"
          className="wss-signin"
          disabled={session.busy}
          onClick={() => void session.signIn()}
        >
          {session.busy
            ? "Signing in…"
            : session.deferred
              ? "Retry sign-in"
              : "Sign in"}
        </button>
      )}
      {session.error && (
        <details className="wss-issue">
          <summary aria-label="Sign-in status" title="Sign-in status">
            !
          </summary>
          <p role={session.deferred ? "status" : "alert"}>{session.error}</p>
        </details>
      )}
    </div>
  );
}
/** The signed-in wallet session, or null outside the provider. */
export function useWalletSession() {
  return useContext(Context);
}
