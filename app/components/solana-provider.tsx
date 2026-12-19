"use client";

import { useEffect, useLayoutEffect, useMemo, useState } from "react";
import {
  ConnectionProvider,
  WalletProvider,
  useWallet,
} from "@solana/wallet-adapter-react";
import {
  isWalletAdapterCompatibleWallet,
  StandardWalletAdapter,
} from "@solana/wallet-standard-wallet-adapter-base";
import { getWallets } from "@wallet-standard/app";
import { LocalizedWalletModalProvider } from "./localized-wallet-modal";
import { RPC_ENDPOINT, RPC_ENDPOINTS, RPC_WS_ENDPOINT } from "../lib/solana";
import { createRpcFetch } from "../lib/rpc-transport";

// WalletProvider snapshots the registry during render and subscribes in an
// effect. Recover extensions that registered between those two steps.
function WalletDiscovery({
  onMissed,
}: {
  onMissed: (adapters: StandardWalletAdapter[]) => void;
}) {
  const { wallets } = useWallet();
  const [initial] = useState(wallets);
  useEffect(() => {
    const registry = getWallets();
    const names = new Set<string>(initial.map(({ adapter }) => adapter.name));
    let missed = registry
      .get()
      .filter(isWalletAdapterCompatibleWallet)
      .filter((wallet) => !names.has(wallet.name))
      .map((wallet) => new StandardWalletAdapter({ wallet }));
    if (!missed.length) return;
    onMissed(missed);
    const unsubscribe = registry.on("unregister", (...removed) => {
      const remaining = missed.filter((adapter) => {
        if (!removed.includes(adapter.wallet)) return true;
        adapter.destroy();
        return false;
      });
      if (remaining.length === missed.length) return;
      missed = remaining;
      onMissed(missed);
    });
    return () => {
      unsubscribe();
      missed.forEach((adapter) => adapter.destroy());
    };
  }, [initial, onMissed]);
  return null;
}

export function SolanaProvider({ children }: { children: React.ReactNode }) {
  const [wallets, setWallets] = useState<StandardWalletAdapter[]>([]);
  const config = useMemo(
    () => ({
      commitment: "confirmed" as const,
      disableRetryOnRateLimit: true,
      wsEndpoint: RPC_WS_ENDPOINT,
      fetch: createRpcFetch(RPC_ENDPOINTS),
    }),
    [],
  );

  return (
    <ConnectionProvider endpoint={RPC_ENDPOINT} config={config}>
      <WalletProvider wallets={wallets} autoConnect={false}>
        <WalletDiscovery onMissed={setWallets} />
        <LocalizedWalletModalProvider>{children}</LocalizedWalletModalProvider>
      </WalletProvider>
    </ConnectionProvider>
  );
}

/** Give each mounted Solana workspace its own cancellable HTTP transport.
 * Closing the workspace aborts in-flight requests and prevents paced/queued
 * requests from reaching an upstream after a switch to another network.
 * A fresh lease on Strict Mode effect replay keeps development restores valid.
 */
export function SolanaWorkspaceProvider({
  children,
}: {
  children: React.ReactNode;
}) {
  const transport = useMemo(() => {
    const lease = { active: true, controller: new AbortController() };
    const fetch = createRpcFetch(RPC_ENDPOINTS, async (input, init) => {
      if (!lease.active) throw new Error("Solana workspace is disconnected.");
      const signal = init?.signal
        ? AbortSignal.any([init.signal, lease.controller.signal])
        : lease.controller.signal;
      return globalThis.fetch(input, { ...init, signal });
    });
    return {
      lease,
      config: {
        commitment: "confirmed" as const,
        disableRetryOnRateLimit: true,
        wsEndpoint: RPC_WS_ENDPOINT,
        fetch,
      },
    };
  }, []);
  useLayoutEffect(() => {
    transport.lease.active = true;
    if (transport.lease.controller.signal.aborted)
      transport.lease.controller = new AbortController();
    return () => {
      transport.lease.active = false;
      transport.lease.controller.abort();
    };
  }, [transport]);
  return (
    <ConnectionProvider endpoint={RPC_ENDPOINT} config={transport.config}>
      {children}
    </ConnectionProvider>
  );
}
