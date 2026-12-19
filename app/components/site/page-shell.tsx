"use client";
/** Shell for pages anyone can read: use app navigation for a Solana wallet
 * or a verified passkey session. */
import type { ReactNode } from "react";
import { AppHeader } from "../app-header";
import { NetworkHeader, useAppShell } from "../network-workspace";

export function PageShell({
  children,
  standalone = false,
}: {
  children: ReactNode;
  standalone?: boolean;
}) {
  const inApp = useAppShell();
  if (!standalone && inApp)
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
