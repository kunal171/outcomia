"use client";
import { CANTON_ENABLED } from "../lib/canton-enabled";
import type { CSSProperties } from "react";
import Link from "next/link";
import { PASSKEYS_ENABLED } from "../lib/auth/passkey";
import { INDEXER_ENABLED } from "../lib/graphql/client";
import { NetworkHeader } from "./network-workspace";
import { useNetworkWallet } from "./network-wallet-provider";
import { useI18n } from "./preferences-provider";

/** App entry at /app: connect a wallet, which selects the network workspace.
 * Marketing content lives on the public landing page. */
export function Dashboard() {
  const { t } = useI18n(),
    { error, busy, openPicker } = useNetworkWallet();
  const passkeysAvailable = PASSKEYS_ENABLED && INDEXER_ENABLED;
  const networks = [
    {
      name: "Solana",
      tag: t("Predictions & spot"),
      body: t(
        "Fast public order books for YES/NO, multi-outcome and spot markets.",
      ),
      wallets: t("Any Solana wallet"),
      tone: "solana" as const,
    },
    ...(CANTON_ENABLED
      ? [
          {
            name: "Canton",
            tag: t("Predictions"),
            body: t("Private, institutional prediction markets and clubs."),
            wallets: "Console · Loop Wallet",
            tone: "canton" as const,
          },
        ]
      : []),
  ];
  return (
    <div className="entry ui-standalone">
      <div className="entry-shell">
        <NetworkHeader />
        <main className="entry-main" aria-labelledby="entry-title">
          <p className="ui-eyebrow lp-in">{t("Open Outcomia")}</p>
          <h1
            id="entry-title"
            className="entry-title lp-in"
            style={{ "--d": 1 } as CSSProperties}
          >
            {CANTON_ENABLED ? t("Choose a network") : t("Connect wallet")}
          </h1>
          <p className="ui-lead lp-in" style={{ "--d": 2 } as CSSProperties}>
            {CANTON_ENABLED
              ? t("Connect a wallet. Its network opens your workspace.")
              : passkeysAvailable
                ? t("Connect a Solana wallet or use a passkey.")
                : t("Connect a Solana wallet to open your workspace.")}
          </p>
          {error ? (
            <p role="alert" className="ui-notice entry-error">
              {error}
            </p>
          ) : null}
          {passkeysAvailable && (
            <div className="entry-passkey">
              <Link className="ui-btn ui-btn-primary" href="/sign-in/passkey">
                {t("Continue with a passkey")}
              </Link>
            </div>
          )}
          <div
            className={`entry-networks${networks.length === 1 ? " entry-networks-one" : ""}`}
          >
            {networks.map((n, i) => (
              <button
                key={n.name}
                type="button"
                className={`entry-network entry-${n.tone} lp-in`}
                style={{ "--d": 3 + i } as CSSProperties}
                disabled={busy}
                onClick={() => openPicker(n.tone)}
              >
                <span className="entry-network-head">
                  <span className="entry-network-name">{n.name}</span>
                  <span className="ui-badge">{n.tag}</span>
                </span>
                <span className="entry-network-body">{n.body}</span>
                <span className="entry-network-foot">
                  <span>{n.wallets}</span>
                  <span className="entry-network-go" aria-hidden="true">
                    →
                  </span>
                </span>
              </button>
            ))}
          </div>
        </main>
      </div>
    </div>
  );
}
