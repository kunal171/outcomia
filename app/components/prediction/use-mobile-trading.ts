"use client";

import { Keypair, type Connection } from "@solana/web3.js";
import { useEffect, useRef, useState } from "react";
import {
  approveMobileTrading,
  readMobileTrading,
  type MobileTrading,
} from "../../lib/smart-wallet/trading";
import { waitForMobileApproval } from "../../lib/smart-wallet/approval";
import {
  clearMobileTradingKey,
  mobileTradingKey,
  rememberMobileTradingKey,
  subscribeMobileTradingKey,
} from "../../lib/smart-wallet/session-key";
import { useWalletSession } from "../wallet-session-provider";

export function useMobileTrading(connection: Connection, eligible: boolean) {
  const user = useWalletSession()?.user;
  const profile =
    eligible &&
    process.env.NEXT_PUBLIC_SMART_WALLETS_ENABLED === "true" &&
    user?.hasPasskey
      ? user.id
      : undefined;
  const [verification, setVerification] = useState<{
    profile: string;
    wallet: MobileTrading;
  }>();
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState(false);
  const currentProfile = useRef(profile);
  currentProfile.current = profile;

  useEffect(() => {
    if (!profile) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = (delay: number) => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => void refresh(), delay);
    };
    async function refresh() {
      try {
        const wallet = await readMobileTrading(controller.signal);
        if (!controller.signal.aborted && profile) {
          setVerification({ profile, wallet });
          // Poll only a pending passkey transaction and when a local key may expire.
          if (wallet.pending) schedule(4_000);
          else if (mobileTradingKey(profile, wallet)) {
            schedule((wallet.sessionExpiresAt - wallet.chainTime) * 1000 + 500);
          }
        }
      } catch {
        if (!controller.signal.aborted) setVerification(undefined);
      }
    }
    const unsubscribe = subscribeMobileTradingKey(() => schedule(0));
    void refresh();
    return () => {
      controller.abort();
      unsubscribe();
      if (timer) clearTimeout(timer);
    };
  }, [profile, busy]);

  const wallet =
    verification?.profile === profile ? verification?.wallet : undefined;

  async function changeSession(end: boolean) {
    if (busy || !profile) return;
    setBusy(true);
    setProblem(undefined);
    try {
      const latest = await readMobileTrading();
      const key = end ? undefined : Keypair.generate();
      const result = await approveMobileTrading(
        latest,
        key ? { kind: "start", session: key } : { kind: "end" },
      );
      if (currentProfile.current !== profile) return;
      if (key) rememberMobileTradingKey(profile, latest, key);
      else clearMobileTradingKey();
      await waitForMobileApproval(connection, result.signature);
      const verified = await readMobileTrading();
      if (currentProfile.current === profile)
        setVerification({ profile, wallet: verified });
    } catch (cause) {
      if (currentProfile.current === profile) {
        setProblem(
          cause instanceof Error
            ? cause.message
            : "Couldn’t change the mobile trading session",
        );
      }
    } finally {
      setBusy(false);
    }
  }

  const signer =
    profile && wallet ? mobileTradingKey(profile, wallet) : undefined;
  return { wallet, signer, busy, problem, changeSession, profile };
}
