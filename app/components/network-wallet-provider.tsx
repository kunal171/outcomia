"use client";

import Link from "next/link";
import { PASSKEYS_ENABLED } from "../lib/auth/passkey";
import { CANTON_ENABLED } from "../lib/canton-enabled";
import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useWallet } from "@solana/wallet-adapter-react";
import { useWalletModal } from "@solana/wallet-adapter-react-ui";
import { useCantonWallet } from "./canton-wallet-provider";
import { useI18n } from "./preferences-provider";
import { INDEXER_ENABLED } from "../lib/graphql/client";
import { walletError } from "../lib/console-wallet";
import { trackEvent } from "../lib/analytics";

type Chain = "solana" | "canton";
type Selection = {
  chain: Chain | null;
  ready: boolean;
  busy: boolean;
  error: string | null;
  disconnect: () => Promise<void>;
  /** Opens the wallet picker, optionally limited to one network's wallets. */
  openPicker: (network?: Chain) => void;
};
const Context = createContext<Selection | null>(null);
const key = "outcomia:active-chain";
/** When the remembered wallet was last in use (ms since the epoch). */
const seenKey = "outcomia:active-chain-seen";
/** A remembered wallet reconnects on reload only if it was in use this
 * recently, so returning after a long break asks to connect again. */
export const RESTORE_WINDOW_MS = 2 * 60 * 60 * 1000;
/** Whether a remembered wallet last seen at `seen` may reconnect at `now`. */
export const restoreAllowed = (seen: string | null, now: number) => {
  const at = Number(seen);
  return Number.isFinite(at) && at > 0 && at <= now && now - at < RESTORE_WINDOW_MS;
};

/** Storage remembers intent only. Live wallet state, never the stored label,
 * determines the active chain. Clear intent before any asynchronous switch so
 * old financial pages cannot remain mounted during wallet approval.
 */
export function NetworkWalletProvider({ children }: { children: ReactNode }) {
  const solana = useWallet();
  const canton = useCantonWallet();
  const { visible, setVisible } = useWalletModal();
  const { t } = useI18n();
  const [intent, setIntent] = useState<Chain | null>(null);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pendingName, setPendingName] = useState<string | null>(null);
  const operation = useRef(false);
  // The wallet the user picked, until it connects. Restores never set it, so
  // a reload is not counted as a new connection.
  const chosenWallet = useRef<{ network: Chain; wallet: string } | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const [picked, setNetwork] = useState<Chain | null>(null);
  // With Canton hidden the picker only ever offers Solana wallets.
  const network = CANTON_ENABLED ? picked : "solana";
  const openPicker = (only?: Chain) => {
    setNetwork(only ?? null);
    setVisible(true);
  };

  function remember(chain: Chain | null) {
    setIntent(chain);
    try {
      if (chain) {
        sessionStorage.setItem(key, chain);
        sessionStorage.setItem(seenKey, String(Date.now()));
      } else {
        sessionStorage.removeItem(key);
        sessionStorage.removeItem(seenKey);
      }
    } catch {
      /* Browser storage is optional; verification is not. */
    }
  }
  useEffect(() => {
    try {
      const saved = sessionStorage.getItem(key);
      // A tab restored after a long break starts disconnected.
      if (saved && !restoreAllowed(sessionStorage.getItem(seenKey), Date.now())) {
        remember(null);
        setReady(true);
        return;
      }
      if (saved === "solana" || (saved === "canton" && CANTON_ENABLED))
        setIntent(saved);
      if (saved === "solana") {
        const name: unknown = JSON.parse(
          localStorage.getItem("walletName") ?? "null",
        );
        if (typeof name === "string") setPendingName(name);
        else remember(null);
      }
    } catch {
      /* Start disconnected. */
    }
    setReady(true);
  }, []);

  // While a wallet is in use, keep its "last seen" time current.
  useEffect(() => {
    if (!intent) return;
    const touch = () => {
      try {
        if (document.visibilityState === "visible")
          sessionStorage.setItem(seenKey, String(Date.now()));
      } catch {
        /* Browser storage is optional. */
      }
    };
    touch();
    const timer = setInterval(touch, 60_000);
    document.addEventListener("visibilitychange", touch);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", touch);
    };
  }, [intent]);

  // Extensions can register after hydration. Keep the saved selection alive
  // briefly, but always release the picker if the extension is gone.
  const waitingForWallet =
    ready && intent === "solana" && !!pendingName &&
    !solana.wallets.some(({ adapter }) => adapter.name === pendingName);
  useEffect(() => {
    if (!waitingForWallet) return;
    const timeout = window.setTimeout(() => {
      chosenWallet.current = null;
      remember(null);
      setPendingName(null);
      setError("The selected Solana wallet is unavailable.");
    }, 3000);
    return () => window.clearTimeout(timeout);
  }, [waitingForWallet, pendingName]);

  // Adapter selection updates React state asynchronously. Connect only once
  // the provider exposes the chosen adapter, including when restoring a hint.
  useEffect(() => {
    if (!ready || !pendingName || intent !== "solana" || operation.current)
      return;
    if (pendingName && solana.wallet?.adapter.name !== pendingName) {
      const target = solana.wallets.find(
        ({ adapter }) => adapter.name === pendingName,
      );
      if (target) solana.select(target.adapter.name);
      return;
    }
    if (!solana.wallet) return;
    if (solana.connected) {
      setPendingName(null);
      return;
    }
    if (solana.connecting) return;
    operation.current = true;
    setBusy(true);
    setPendingName(null);
    // A preapproved extension can emit "connect" synchronously. Wait until
    // the provider has attached its listeners for the newly selected adapter.
    void Promise.resolve()
      .then(() => solana.connect())
      .catch((cause) => {
        chosenWallet.current = null;
        remember(null);
        setError(walletError(cause));
      })
      .finally(() => {
        operation.current = false;
        setBusy(false);
      });
  }, [
    ready,
    intent,
    pendingName,
    solana.wallet,
    solana.connected,
    solana.connecting,
    solana.connect,
    solana.select,
    solana.wallets,
    busy,
  ]);

  useEffect(() => {
    if (visible) dialog.current?.showModal();
    else {
      dialog.current?.close();
      setNetwork(null);
    }
  }, [visible]);

  async function disconnect() {
    if (operation.current) return;
    operation.current = true;
    setBusy(true);
    setError(null);
    remember(null);
    setPendingName(null);
    try {
      if (solana.connected) {
        if (INDEXER_ENABLED)
          await fetch("/api/indexer/auth/logout", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: "{}",
            keepalive: true,
          }).catch(() => {});
        await solana.disconnect();
      }
      solana.select(null);
      if (canton.requiresDisconnect) await canton.disconnect();
    } catch (cause) {
      setError(walletError(cause));
    } finally {
      operation.current = false;
      setBusy(false);
    }
  }

  async function choose(chain: Chain, name?: string) {
    if (operation.current) return;
    operation.current = true;
    setBusy(true);
    setError(null);
    remember(null);
    setPendingName(null);
    try {
      // Revocation completes before attempting the other wallet. If it fails,
      // stay locally disconnected and show the diagnostic instead of proceeding.
      if (solana.connected) {
        if (INDEXER_ENABLED)
          await fetch("/api/indexer/auth/logout", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: "{}",
            keepalive: true,
          }).catch(() => {});
        await solana.disconnect();
      }
      if (chain === "canton") solana.select(null);
      if (canton.requiresDisconnect) await canton.disconnect();
      if (chain === "canton") {
        remember("canton");
        chosenWallet.current = {
          network: "canton",
          wallet: name === "loop" ? "loop" : "console",
        };
        // Loop mounts its approval dialog outside this picker. Release the
        // native modal first so its QR code and wallet links remain interactive.
        setVisible(false);
        dialog.current?.close();
        await canton.connect(name === "loop" ? "loop" : "console");
      } else {
        const target = solana.wallets.find(
          ({ adapter }) => adapter.name === name,
        );
        if (!target)
          throw new Error("The selected Solana wallet is unavailable.");
        remember("solana");
        chosenWallet.current = {
          network: "solana",
          wallet: target.adapter.name,
        };
        setPendingName(target.adapter.name);
      }
      setVisible(false);
    } catch (cause) {
      chosenWallet.current = null;
      remember(null);
      setError(walletError(cause));
    } finally {
      operation.current = false;
      setBusy(false);
    }
  }
  const cantonBusy = ["connecting", "checking", "disconnecting"].includes(
    canton.state.kind,
  );
  const locked =
    busy ||
    !!pendingName ||
    cantonBusy ||
    solana.connecting ||
    solana.disconnecting;
  const chain =
    !locked && intent === "canton" && canton.state.session
      ? "canton"
      : !locked && intent === "solana" && solana.connected && solana.publicKey
        ? "solana"
        : null;
  const diagnostic = error ?? (intent !== "solana" ? canton.state.error : null);
  const available = ready
    ? solana.wallets.filter(
        ({ readyState }) =>
          readyState === "Installed" || readyState === "Loadable",
      )
    : [];

  // One wallet_connected event per connection the user picked.
  useEffect(() => {
    const pending = chosenWallet.current;
    if (!chain || !pending || pending.network !== chain) return;
    chosenWallet.current = null;
    trackEvent("wallet_connected", {
      network: chain,
      wallet_name: pending.wallet,
    });
  }, [chain]);

  return (
    <Context.Provider
      value={{
        chain,
        ready,
        busy: locked,
        error: diagnostic,
        disconnect,
        openPicker,
      }}
    >
      {children}
      <dialog
        ref={dialog}
        className="preferences-dialog wallet-picker"
        aria-labelledby="network-wallet-title"
        onClose={() => setVisible(false)}
      >
        <div className="preferences-heading">
          <h2 id="network-wallet-title">
            {t(
              network === "solana"
                ? "Connect a Solana wallet"
                : network === "canton"
                  ? "Connect a Canton wallet"
                  : "Connect wallet",
            )}
          </h2>
          <button
            type="button"
            aria-label={t("Close wallet selector")}
            onClick={() => setVisible(false)}
          >
            ×
          </button>
        </div>
        {PASSKEYS_ENABLED && INDEXER_ENABLED && network !== "canton" && (
          <Link
            className="ui-btn ui-btn-primary ui-btn-block wallet-picker-passkey"
            href="/sign-in/passkey"
            onClick={() => setVisible(false)}
          >
            {t("Continue with a passkey")}
          </Link>
        )}
        <ul>
          {network !== "solana" && (
            <>
              <li>
                <button
                  type="button"
                  disabled={locked}
                  onClick={() => void choose("canton", "loop")}
                >
                  <span className="chain-wallet-icon" aria-hidden="true">
                    L
                  </span>
                  <span>
                    Loop Wallet <small>Canton</small>
                  </span>
                </button>
              </li>
              <li>
                <button
                  type="button"
                  disabled={locked}
                  onClick={() => void choose("canton")}
                >
                  <span className="chain-wallet-icon" aria-hidden="true">
                    C
                  </span>
                  <span>
                    Console Wallet <small>Canton</small>
                  </span>
                </button>
              </li>
            </>
          )}
          {network !== "canton" &&
            available.map(({ adapter }) => (
              <li key={adapter.name}>
                <button
                  type="button"
                  disabled={locked}
                  onClick={() => void choose("solana", adapter.name)}
                >
                  <img src={adapter.icon} width="28" height="28" alt="" />
                  <span>
                    {adapter.name}
                    <small>Solana</small>
                  </span>
                </button>
              </li>
            ))}
        </ul>
        {network !== "canton" && !available.length && (
          <p>{t("Install a compatible Solana wallet to continue.")}</p>
        )}
        {network !== "solana" && (
          <>
            <a href="https://looptech.io/" target="_blank" rel="noreferrer">
              Loop Wallet ↗
            </a>
            <a
              href="https://consolewallet.io/"
              target="_blank"
              rel="noreferrer"
            >
              {t("Get Console Wallet")} ↗
            </a>
          </>
        )}
        {locked && <p role="status">{t("Checking wallet…")}</p>}
        {diagnostic && <p role="alert">{diagnostic}</p>}
      </dialog>
    </Context.Provider>
  );
}

export function useNetworkWallet() {
  const value = useContext(Context);
  if (!value) throw new Error("NetworkWalletProvider is required.");
  return value;
}

/** One picker for landing, Canton and existing Solana pages. */
export function SharedWalletButton() {
  const { chain, busy, disconnect } = useNetworkWallet();
  const { setVisible } = useWalletModal();
  const { t } = useI18n();
  return (
    <div className="network-wallet-actions">
      <button
        className="wallet-adapter-button wallet-adapter-button-trigger"
        type="button"
        disabled={busy}
        onClick={() => setVisible(true)}
      >
        {busy
          ? t("Checking wallet…")
          : chain
            ? t("Change wallet")
            : t("Connect wallet")}
      </button>
      {chain && (
        <button
          className="network-disconnect"
          type="button"
          onClick={() => void disconnect()}
        >
          {t("Disconnect")}
        </button>
      )}
    </div>
  );
}
