"use client";
import { useConnection } from "@solana/wallet-adapter-react";
import {
  CHALLENGE_DISCRIMINATOR,
  CHALLENGE_INVITEE_OFFSET,
} from "../lib/challenges";
import { PROGRAM_ID } from "../lib/solana";
import { useI18n } from "./preferences-provider";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useWallet } from "@solana/wallet-adapter-react";
import { SharedWalletButton } from "./network-wallet-provider";
import { WalletSessionStatus, useWalletSession } from "./wallet-session-provider";
import { DisplayPreferences } from "./display-preferences";
import { BrandMark, OutcomiaBrand } from "./workspace-brand";
export { OutcomiaBrand } from "./workspace-brand";
import { supportsPasskey } from "../lib/routes";
import { NETWORK } from "../lib/solana";
import { useProtocolRole } from "./protocol-role-provider";
import { CLUBS_ENABLED } from "../lib/clubs";

const roleLabels = {
  disconnected: null,
  uninitialized: "Setup required",
  "super-admin": "Super admin",
  admin: "Admin",
  disabled: "Admin disabled",
  user: null,
};

type NavigationItem = {
  href: string;
  label: string;
  icon:
    | "trending"
    | "prediction"
    | "spot"
    | "wallet"
    | "faucet"
    | "leaderboard"
    | "stats"
    | "guide"
    | "profile"
    | "orders"
    | "admins"
    | "create"
    | "clubs"
    | "gameday"
    | "esports"
    | "callouts";
  active: boolean;
  soon?: boolean;
  /** Changes on its own; shown with a pulsing dot. */
  live?: boolean;
  /** Something waiting for the wallet, such as challenges to answer. */
  count?: number;
};

function NavigationIcon({ name }: { name: NavigationItem["icon"] }) {
  const paths = {
    trending:
      "M12 21a6.5 6.5 0 0 0 6.5-6.5c0-4.2-3.1-6.6-4.3-10.6-1.9 1.6-2.8 3.6-2.9 5.6-.9-.7-1.5-1.7-1.7-2.7C7.7 8.6 5.5 11.3 5.5 14.5A6.5 6.5 0 0 0 12 21Z M12 21a2.6 2.6 0 0 1-2.6-2.6c0-1.5 1.1-2.4 2.6-4.2 1.5 1.8 2.6 2.7 2.6 4.2A2.6 2.6 0 0 1 12 21Z",
    prediction: "M12 3 21 12 12 21 3 12 12 3Z M8 12h8 M12 8v8",
    spot: "M4 8h15l-4-4 M20 16H5l4 4",
    wallet: "M20 8V5H5a2 2 0 0 0 0 4h15v11H5a2 2 0 0 1-2-2V7 M16 12h5v5h-5z",
    faucet: "M12 3s6 6.5 6 11a6 6 0 0 1-12 0c0-4.5 6-11 6-11Z",
    leaderboard:
      "M8 21h8 M12 17v4 M7 4h10v5a5 5 0 0 1-10 0V4Z M7 6H4v1a3 3 0 0 0 3 3 M17 6h3v1a3 3 0 0 1-3 3",
    stats: "M4 20h16 M7 16v-4 M12 16V7 M17 16v-7",
    guide:
      "M4 5a2 2 0 0 1 2-2h5v17H6a2 2 0 0 0-2 2V5Z M20 5a2 2 0 0 0-2-2h-5v17h5a2 2 0 0 1 2 2V5Z",
    profile:
      "M4 4h16v16H4z M12 12a3 3 0 1 0 0-6 3 3 0 0 0 0 6 M7 18a5 5 0 0 1 10 0",
    orders: "M8 6h12 M8 12h12 M8 18h12 M3 6h1 M3 12h1 M3 18h1",
    admins:
      "M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2 M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8 M17 4a4 4 0 0 1 0 8 M22 21v-2a4 4 0 0 0-3-3.87",
    create: "M12 5v14 M5 12h14",
    gameday:
      "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Z M12 8l4 3-1.5 4.5h-5L8 11l4-3Z M12 3v5 M16 11l4.6-1.5 M14.5 15.5l3 3.8 M9.5 15.5l-3 3.8 M8 11 3.4 9.5",
    callouts: "M4 5h16v11H9l-5 4V5Z M8 9h8 M8 12h5",
    esports:
      "M7 8h10a4.5 4.5 0 0 1 4.4 5.4l-.8 3.8a2.4 2.4 0 0 1-4.2 1L14.5 16h-5l-1.9 2.2a2.4 2.4 0 0 1-4.2-1l-.8-3.8A4.5 4.5 0 0 1 7 8Z M8 11v3 M6.5 12.5h3 M15.5 12h.01 M17.5 14h.01",
    clubs:
      "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8 M4 21v-1a6 6 0 0 1 6-6h4a6 6 0 0 1 6 6v1",
  };
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={paths[name]} />
    </svg>
  );
}

/** Shared navigation keeps desktop and modal mobile links under the same role checks. */
export function AppHeader() {
  const { t } = useI18n();

  const pathname = usePathname();
  const owner = useWallet().publicKey?.toBase58() ?? null;
  const user = useWalletSession()?.user;
  const mobileSession = !owner && user?.hasPasskey && user.signedInWith === "passkey";
  const profileWallet = owner ?? (mobileSession ? user.wallet : null);
  const profilePage = profileWallet ? `/u/${profileWallet}` : mobileSession ? "/profile" : null;
  const walletPage = mobileSession ? "/wallet/access" : "/wallet";
  const waiting = useWaitingChallenges(owner);
  const { role, loading } = useProtocolRole();
  const roleLabel = loading ? "Checking role" : roleLabels[role];
  const isSuperAdmin = !loading && role === "super-admin";
  const canCreateMarket =
    !loading && (role === "super-admin" || role === "admin");
  const canViewOrders = !loading && role !== "disconnected";
  const drawer = useRef<HTMLDialogElement>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  useEffect(() => {
    let saved = document.documentElement.dataset.sidebarCollapsed === "true";
    try {
      const stored =
        localStorage.getItem("outcomia:sidebar-collapsed") ??
        localStorage.getItem("tidebook:sidebar-collapsed");
      if (stored !== null) saved = stored === "true";
    } catch {
      /* Navigation still works when browser storage is unavailable. */
    }
    document.documentElement.dataset.sidebarCollapsed = String(saved);
    setCollapsed(saved);
  }, []);
  function toggleSidebar() {
    const next = !collapsed;
    setCollapsed(next);
    document.documentElement.dataset.sidebarCollapsed = String(next);
    try {
      localStorage.setItem("outcomia:sidebar-collapsed", String(next));
    } catch {
      /* The current page still keeps the selected layout. */
    }
  }

  // A modal opened on a phone must not keep the desktop page inert after resizing.
  useEffect(() => {
    const desktop = window.matchMedia("(min-width: 1201px)");
    function onResize() {
      if (desktop.matches) drawer.current?.close();
    }
    desktop.addEventListener("change", onResize);
    return () => desktop.removeEventListener("change", onResize);
  }, []);
  useEffect(() => {
    drawer.current?.close();
  }, [pathname]);

  const items: NavigationItem[] = [
    {
      href: "/trending",
      label: "Trending",
      icon: "trending",
      live: true,
      active: pathname === "/trending",
    },
    {
      href: "/predictions",
      label: "Predictions",
      icon: "prediction",
      active:
        pathname.startsWith("/predictions") && pathname !== "/predictions/new",
    },
    {
      href: "/markets",
      label: "Spot markets",
      icon: "spot",
      active:
        pathname === "/markets" ||
        (pathname.startsWith("/markets/") &&
          !pathname.startsWith("/markets/new")),
    },
    {
      href: "/gameday/live",
      label: "GameDay",
      icon: "gameday",
      active:
        pathname === "/gameday" ||
        pathname === "/gameday/live" ||
        pathname === "/gameday/past" ||
        pathname.startsWith("/gameday/match/"),
    },
    {
      href: "/esports",
      label: "Esports",
      icon: "esports",
      active: pathname === "/esports",
      soon: true,
    },
    {
      href: "/gameday/callouts",
      label: "Callouts",
      icon: "callouts",
      count: waiting,
      active:
        pathname === "/gameday/callouts" ||
        pathname === "/gameday/challenges" ||
        pathname.startsWith("/c/") ||
        pathname.startsWith("/d/"),
    },
    {
      href: walletPage,
      label: "Wallet",
      icon: "wallet",
      active: pathname === walletPage,
    },
    {
      href: "/leaderboard",
      label: "Leaderboard",
      icon: "leaderboard",
      active: pathname === "/leaderboard",
    },
    {
      href: "/stats",
      label: "Stats",
      icon: "stats",
      active: pathname === "/stats",
    },
    ...(profilePage
      ? [
          {
            href: profilePage,
            label: "My profile",
            icon: "profile" as const,
            active: pathname === profilePage || pathname === `${profilePage}/edit`,
          },
        ]
      : []),
    {
      href: "/faucet",
      label: "Faucet",
      icon: "faucet",
      active: pathname === "/faucet",
    },
    ...(CLUBS_ENABLED
      ? [
          {
            href: "/clubs",
            label: "Clubs",
            icon: "clubs" as const,
            active:
              pathname.startsWith("/clubs") && pathname !== "/clubs/creators",
          },
        ]
      : []),
    ...(canViewOrders
      ? [
          {
            href: "/orders",
            label: "Orders",
            icon: "orders" as const,
            active: pathname === "/orders",
          },
        ]
      : []),
    ...(isSuperAdmin
      ? [
          {
            href: "/admin",
            label: "Manage admins",
            icon: "admins" as const,
            active: pathname === "/admin",
          },
        ]
      : []),
    ...(canCreateMarket
      ? [
          {
            href: "/clubs/creators",
            label: "Club creators",
            icon: "admins" as const,
            active: pathname === "/clubs/creators",
          },
        ]
      : []),
    ...(canCreateMarket
      ? [
          {
            href: "/disputes",
            label: "Disputes",
            icon: "orders" as const,
            active: pathname === "/disputes",
          },
        ]
      : []),
    ...(canCreateMarket
      ? [
          {
            href: "/markets/new",
            label: "Create market",
            icon: "create" as const,
            active:
              pathname.startsWith("/markets/new") ||
              pathname === "/predictions/new",
          },
        ]
      : []),
  ];
  const visibleItems = mobileSession
    ? items.filter((item) => supportsPasskey(item.href))
    : items;
  function navigation(id?: string) {
    return (
      <nav id={id} className="sidebar-nav" aria-label={t("Primary navigation")}>
        {visibleItems.map((item) => (
          <Link
            key={item.href}
            href={item.href}
            aria-label={t(item.label)}
            title={t(item.label)}
            aria-current={item.active ? "page" : undefined}
            onClick={() => drawer.current?.close()}
          >
            <NavigationIcon name={item.icon} />
            <span>{t(item.label)}</span>
            {item.soon ? (
              <span className="sidebar-soon">{t("Soon")}</span>
            ) : item.live ? (
              <span className="sidebar-live" aria-hidden="true" />
            ) : item.count ? (
              <span
                className="sidebar-count"
                aria-label={t("{value0} waiting for you", {
                  value0: item.count,
                })}
              >
                {item.count}
              </span>
            ) : (
              <span className="sidebar-link-arrow" aria-hidden="true">
                ↗
              </span>
            )}
          </Link>
        ))}
      </nav>
    );
  }
  /** Help sits at the bottom of the sidebar, apart from the app sections. */
  function help() {
    const active = pathname === "/guide" || pathname.startsWith("/guide/");
    return (
      <nav className="sidebar-nav sidebar-help" aria-label={t("Help")}>
        <Link
          href="/guide/welcome"
          aria-label={t("How to use")}
          title={t("How to use")}
          aria-current={active ? "page" : undefined}
          onClick={() => drawer.current?.close()}
        >
          <NavigationIcon name="guide" />
          <span>{t("How to use")}</span>
          <span className="sidebar-link-arrow" aria-hidden="true">
            ↗
          </span>
        </Link>
      </nav>
    );
  }
  function footer() {
    return (
      <div className="sidebar-footer">
        <span>
          <span className="network-dot" aria-hidden="true" />{" "}
          {t("Solana {value0}", { value0: NETWORK })}
        </span>
      </div>
    );
  }
  return (
    <>
      <aside className="app-sidebar" aria-label={t("Outcomia sidebar")}>
        <div className="sidebar-brand-heading">
          <button
            type="button"
            className="sidebar-brand-toggle"
            onClick={toggleSidebar}
            aria-label={collapsed ? t("Expand sidebar") : t("Collapse sidebar")}
            aria-expanded={!collapsed}
            aria-controls="outcomia-desktop-navigation"
            title={collapsed ? t("Expand sidebar") : t("Collapse sidebar")}
          >
            <BrandMark />
          </button>
          <Link className="sidebar-brand-name" href="/">
            Outcomia
          </Link>
        </div>

        {navigation("outcomia-desktop-navigation")}
        {help()}
        {footer()}
      </aside>
      <header className="topbar">
        <div className="mobile-brand-row">
          <button
            type="button"
            className="sidebar-menu-toggle"
            aria-label={t("Open navigation")}
            aria-haspopup="dialog"
            aria-controls="outcomia-navigation-drawer"
            aria-expanded={menuOpen}
            onClick={() => {
              drawer.current?.showModal();
              setMenuOpen(true);
            }}
          >
            <svg
              width="20"
              height="20"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.7"
              strokeLinecap="round"
              aria-hidden="true"
            >
              <path d="M4 6h16 M4 12h16 M4 18h16" />
            </svg>
          </button>
          <OutcomiaBrand />
        </div>
        <div className="topbar-actions">
          {roleLabel && (
            <span className={`role-badge role-${role}`}>{t(roleLabel)}</span>
          )}
          <span className="network-pill">
            <span className="network-dot" />
            {NETWORK}
          </span>
          <DisplayPreferences />
          <WalletSessionStatus />
          {mobileSession ? (
            <Link className="ui-btn ui-btn-sm" href="/wallet/access">
              {t("Passkey settings")}
            </Link>
          ) : <SharedWalletButton />}
        </div>
      </header>
      <dialog
        className="sidebar-drawer"
        id="outcomia-navigation-drawer"
        ref={drawer}
        aria-label={t("Navigation menu")}
        onClose={() => setMenuOpen(false)}
        onClick={(event) => {
          if (event.target !== event.currentTarget) return;
          const rect = event.currentTarget.getBoundingClientRect();
          if (
            event.clientX < rect.left ||
            event.clientX > rect.right ||
            event.clientY < rect.top ||
            event.clientY > rect.bottom
          )
            event.currentTarget.close();
        }}
      >
        <div className="sidebar-drawer-heading">
          <div className="sidebar-brand-heading">
            <button
              type="button"
              className="sidebar-brand-toggle"
              aria-label={t("Hide navigation")}
              onClick={() => drawer.current?.close()}
            >
              <BrandMark />
            </button>
            <Link
              className="sidebar-brand-name"
              href="/"
              onClick={() => drawer.current?.close()}
            >
              Outcomia
            </Link>
          </div>
          <button
            type="button"
            className="sidebar-close"
            aria-label={t("Close navigation")}
            onClick={() => drawer.current?.close()}
          >
            ×
          </button>
        </div>

        {navigation()}
        {help()}
        {footer()}
      </dialog>
    </>
  );
}

/** Open challenges sent to this wallet, refreshed every minute. */
function useWaitingChallenges(owner: string | null) {
  const { connection } = useConnection();
  const [count, setCount] = useState(0);
  useEffect(() => {
    if (!owner) return setCount(0);
    let dead = false;
    const read = () =>
      connection
        .getProgramAccounts(PROGRAM_ID, {
          commitment: "confirmed",
          dataSlice: { offset: 0, length: 0 },
          filters: [
            { memcmp: { offset: 0, bytes: CHALLENGE_DISCRIMINATOR } },
            { memcmp: { offset: CHALLENGE_INVITEE_OFFSET, bytes: owner } },
          ],
        })
        .then((rows) => !dead && setCount(rows.length))
        .catch(() => {});
    read();
    const timer = setInterval(read, 60_000);
    return () => {
      dead = true;
      clearInterval(timer);
    };
  }, [owner, connection]);
  return count;
}
