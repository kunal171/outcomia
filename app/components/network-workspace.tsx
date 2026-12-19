"use client";
import { PASSKEYS_ENABLED } from "../lib/auth/passkey";
import { APP_HOME, isOpenRoute, isPasskeyRoute, supportsPasskey } from "../lib/routes";

import { useEffect, type ReactNode } from "react";
import { INDEXER_ENABLED } from "../lib/graphql/client";
import { usePathname, useRouter } from "next/navigation";
import { OutcomiaBrand } from "./workspace-brand";
import { DisplayPreferences } from "./display-preferences";
import { useI18n } from "./preferences-provider";
import { SolanaWorkspaceProvider } from "./solana-provider";
import { WalletSessionProvider, useWalletSession } from "./wallet-session-provider";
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
const mobileWorkspaceEnabled =
  PASSKEYS_ENABLED && INDEXER_ENABLED &&
  process.env.NEXT_PUBLIC_SMART_WALLETS_ENABLED === "true";
export { APP_HOME };

export function NetworkBoundary({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  if (PUBLIC_ROUTES.has(pathname)) return <>{children}</>;
  return <WalletBoundary>{children}</WalletBoundary>;
}

function WalletBoundary({ children }: { children: ReactNode }) {
  const { chain, ready, busy } = useNetworkWallet();
  const pathname = usePathname();
  // Keep one session across client navigation. A passkey identifies the user
  // but never selects an adapter or grants a transaction signer.
  const checkPasskey = mobileWorkspaceEnabled && ready && !busy && !chain &&
    pathname !== "/sign-in/passkey";
  if (checkPasskey)
    return (
      <WalletSessionProvider passkeyOnly>
        <WorkspaceRoutes>{children}</WorkspaceRoutes>
      </WalletSessionProvider>
    );
  return <WorkspaceRoutes>{children}</WorkspaceRoutes>;
}

/** Public pages use this for layout only. Trading still checks the real wallet. */
export function useAppShell() {
  const { chain } = useNetworkWallet();
  const session = useWalletSession();
  return chain === "solana" || (!chain && session?.user?.signedInWith === "passkey");
}

function WorkspaceRoutes({ children }: { children: ReactNode }) {
  const { chain, ready, busy } = useNetworkWallet();
  const pathname = usePathname();
  const router = useRouter();
  const { t } = useI18n();
  const session = useWalletSession();
  const cantonRoute = pathname.startsWith("/canton/");
  const open = isOpenRoute(pathname);
  const mobileSession = session?.user?.signedInWith === "passkey";
  const passkeyRoute = mobileSession && supportsPasskey(pathname);
  const enterMobileWorkspace = mobileSession && pathname === APP_HOME;
  const checkingPasskey = session?.restoring;
  const destination = chain === "canton" ? "/canton/markets" : "/predictions";
  const allowed =
    chain === "canton"
      ? cantonRoute
      : passkeyRoute || (chain === "solana" && !cantonRoute && pathname !== APP_HOME);
  useEffect(() => {
    if (!ready || busy || open || checkingPasskey || passkeyRoute) return;
    if (enterMobileWorkspace || (chain && !allowed)) router.replace(destination);
    else if (!chain && pathname !== APP_HOME) router.replace(APP_HOME);
  }, [chain, ready, busy, open, allowed, destination, pathname, router, checkingPasskey, passkeyRoute, enterMobileWorkspace]);
  if (isPasskeyRoute(pathname) && chain === "canton") return <>{children}</>;
  const visitor = !chain && !mobileSession && !checkingPasskey;
  if (visitor && (pathname === APP_HOME || open) && (ready || !mobileWorkspaceEnabled))
    return <>{children}</>;
  if (!ready || busy || !allowed)
    return (
      <main className="network-wait" role="status">
        {t("Checking wallet…")}
      </main>
    );
  if (chain === "solana" || passkeyRoute) {
    const content = <ProtocolRoleProvider>{children}</ProtocolRoleProvider>;
    return (
      <SolanaWorkspaceProvider>
        {passkeyRoute ? content : <WalletSessionProvider>{content}</WalletSessionProvider>}
      </SolanaWorkspaceProvider>
    );
  }
  return <>{children}</>;
}
