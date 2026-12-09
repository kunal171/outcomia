"use client";
/** Shell for pages anyone can read: inside the app for a connected Solana
 * wallet, standalone otherwise. */
import type { ReactNode } from "react";
import { AppHeader } from "../app-header";
import { useNetworkWallet } from "../network-wallet-provider";
import { NetworkHeader } from "../network-workspace";

export function PageShell({
  children,
  standalone = false,
}: {
  children: ReactNode;
  standalone?: boolean;
}) {
  const { chain } = useNetworkWallet();
  if (!standalone && chain === "solana")
    return (
      <div className="app-shell">
        <AppHeader />
        <main className="route-shell site-page">{children}</main>
      </div>
    );
  return (
    <div className="ui-standalone gd-standalone">
      <div className="entry-shell">
        <NetworkHeader />
        <main className="site-page">{children}</main>
      </div>
    </div>
  );
}
