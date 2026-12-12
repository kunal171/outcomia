"use client";
import { PASSKEYS_ENABLED } from "../lib/auth/passkey";
import { APP_HOME } from "../lib/routes";

import { useEffect, useState, type ReactNode } from "react";
import { callWalletAuth, type WalletUser } from "../lib/auth/client";
import { INDEXER_ENABLED } from "../lib/graphql/client";
import { usePathname, useRouter } from "next/navigation";
import { OutcomiaBrand } from "./workspace-brand";
import { DisplayPreferences } from "./display-preferences";
import { useI18n } from "./preferences-provider";
import { SolanaWorkspaceProvider } from "./solana-provider";
import { WalletSessionProvider } from "./wallet-session-provider";
import { ProtocolRoleProvider } from "./protocol-role-provider";
import {
  SharedWalletButton,
  useNetworkWallet,
} from "./network-wallet-provider";

export function NetworkHeader() {
  const { chain } = useNetworkWallet();
  return (
    <header className="network-header">
      <OutcomiaBrand />
      <div className="network-header-actions">
        {chain && (
          <span className="network-pill">
            {chain === "canton" ? "Canton" : "Solana"}
          </span>
        )}
        <DisplayPreferences />
        <SharedWalletButton />
      </div>
    </header>
  );
}

/** Children that read Solana accounts never mount for a Canton session.
 * This is UI isolation, not authorization: each backend must enforce ownership.
 * A remembered URL cannot select a network or grant access to a workspace.
 */
/** Standalone pages that use the same shell for connected wallets and visitors. */
const PUBLIC_ROUTES = new Set(["/", "/about", "/design"]);
/** Pages anyone may read; a connected wallet sees them inside the app.
 * Callout and challenge links must open for whoever receives them. */
const OPEN_ROUTES = new Set([
  "/gameday",
  "/gameday/live",
  "/gameday/past",
  "/gameday/team",
  "/gameday/callouts",
  "/gameday/challenges",
  "/esports",
  "/trending",
  "/stats",
  "/terms",
  "/contact",
]);
const isPasskeyRoute = (path: string) =>
  PASSKEYS_ENABLED && (path === "/wallet/access" || path === "/sign-in/passkey");
const mobileWorkspaceEnabled =
  PASSKEYS_ENABLED && INDEXER_ENABLED &&
  process.env.NEXT_PUBLIC_SMART_WALLETS_ENABLED === "true";
const isMobileMarketRoute = (path: string) =>
  path === "/predictions" || /^\/predictions\/[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(path);
const isOpenRoute = (path: string) =>
  isPasskeyRoute(path) ||
  OPEN_ROUTES.has(path) ||
  path.startsWith("/gameday/match/") ||
  path.startsWith("/c/") ||
  path.startsWith("/d/") ||
  path === "/guide" ||
  path.startsWith("/guide/");
export { APP_HOME };

export function NetworkBoundary({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  if (PUBLIC_ROUTES.has(pathname)) return <>{children}</>;
  return <WalletBoundary>{children}</WalletBoundary>;
}

function WalletBoundary({ children }: { children: ReactNode }) {
  const { chain, ready, busy } = useNetworkWallet();
  const pathname = usePathname();
  const router = useRouter();
  const { t } = useI18n();
  const cantonRoute =
    pathname === "/canton/markets" || pathname.startsWith("/canton/");
  const open = isOpenRoute(pathname);
  const mobileMarketRoute = isMobileMarketRoute(pathname);
  const verifyPasskey =
    mobileWorkspaceEnabled && ready && !busy && !chain &&
    (pathname === APP_HOME || mobileMarketRoute);
  const [passkey, setPasskey] = useState<boolean>();
  useEffect(() => {
    if (!verifyPasskey) {
      setPasskey(undefined);
      return;
    }
    const controller = new AbortController();
    void callWalletAuth<WalletUser | null>("me", undefined, controller.signal)
      .then((profile) => {
        if (!controller.signal.aborted) {
          setPasskey(profile?.signedInWith === "passkey" && profile.hasPasskey === true);
        }
      })
      .catch(() => { if (!controller.signal.aborted) setPasskey(false); });
    return () => controller.abort();
  }, [verifyPasskey]);
  const mobileSession = verifyPasskey && passkey === true;
  const passkeyMarkets = mobileSession && mobileMarketRoute;
  const enterMobileWorkspace = mobileSession && pathname === APP_HOME;
  const checkingPasskey = verifyPasskey && passkey === undefined;
  const destination = chain === "canton" ? "/canton/markets" : "/predictions";
  const allowed =
    chain === "canton"
      ? cantonRoute
      : passkeyMarkets || (chain === "solana" && !cantonRoute && pathname !== APP_HOME);
  useEffect(() => {
    if (!ready || busy || open || checkingPasskey || passkeyMarkets) return;
    if (enterMobileWorkspace || (chain && !allowed)) router.replace(destination);
    else if (!chain && pathname !== APP_HOME) router.replace(APP_HOME);
  }, [chain, ready, busy, open, allowed, destination, pathname, router, checkingPasskey, passkeyMarkets, enterMobileWorkspace]);
  if (isPasskeyRoute(pathname) && chain !== "solana") return <>{children}</>;
  if ((pathname === APP_HOME || open) && !chain && !enterMobileWorkspace) return <>{children}</>;
  if (!ready || busy || !allowed)
    return (
      <main className="network-wait" role="status">
        {t("Checking wallet…")}
      </main>
    );
  if (chain === "solana" || passkeyMarkets)
    return (
      <SolanaWorkspaceProvider>
        <WalletSessionProvider>
          <ProtocolRoleProvider>{children}</ProtocolRoleProvider>
        </WalletSessionProvider>
      </SolanaWorkspaceProvider>
    );
  return <>{children}</>;
}
