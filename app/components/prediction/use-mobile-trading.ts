"use client";

import { WalletSignInRequired } from "../../lib/auth/client";
import { IndexerUnavailableError } from "../../lib/graphql/client";
import type { Connection } from "@solana/web3.js";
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
    wallet?: MobileTrading;
    failure?: "signed-out" | "unavailable";
  }>();
  const [attempt, setAttempt] = useState(0);
  const retry = () => {
    setVerification(undefined);
    setAttempt((n) => n + 1);
  };
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState(false);
  const currentProfile = useRef(profile);
  currentProfile.current = profile;

  useEffect(() => {
    if (!profile) {
      setVerification(undefined);
      return;
    }
    const account = profile;
    let request: AbortController | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let retries = 0;
    const schedule = (delay: number) => {
      clearTimeout(timer);
      timer = setTimeout(refresh, delay);
    };
    async function refresh() {
      clearTimeout(timer);
      request?.abort();
      const controller = new AbortController();
      request = controller;
      try {
        const wallet = await readMobileTrading(controller.signal);
        if (controller.signal.aborted) return;
        retries = 0;
        setVerification({ profile: account, wallet });
        // Even after a reload the on-chain session may still be active.
        if (wallet.pending) schedule(4_000);
        else if (wallet.session && wallet.sessionExpiresAt > wallet.chainTime)
          schedule((wallet.sessionExpiresAt - wallet.chainTime) * 1000 + 500);
      } catch (cause) {
        if (controller.signal.aborted) return;
        setVerification({
          profile: account,
          failure: cause instanceof WalletSignInRequired ? "signed-out" : "unavailable",
        });
        // Only retry the status read. Orders and approvals need a user action.
        if (cause instanceof IndexerUnavailableError && retries < 3) {
          schedule(2_000 * 2 ** retries);
          retries++;
        }
      }
    }
    const resume = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    document.addEventListener("visibilitychange", resume);
    const unsubscribe = subscribeMobileTradingKey(() => schedule(0));
    void refresh();
    return () => {
      request?.abort();
      unsubscribe();
      document.removeEventListener("visibilitychange", resume);
      clearTimeout(timer);
    };
  }, [profile, busy, attempt]);

  const status = verification?.profile === profile ? verification : undefined;
  const wallet = status?.wallet;

  async function endSession() {
    if (busy || !profile) return;
    setBusy(true);
    setProblem(undefined);
    try {
      const latest = await readMobileTrading();
      const result = await approveMobileTrading(latest, { kind: "end" });
      if (currentProfile.current !== profile) return;
      clearMobileTradingKey();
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
  return {
    wallet, signer, busy, problem, endSession, profile, retry,
    failure: status?.failure,
    passkeyLogin: user?.signedInWith === "passkey",
  };
}
