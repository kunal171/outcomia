import type { Keypair } from "@solana/web3.js";
import type { MobileTrading } from "./trading";

/** The browser holds one short-lived key in memory and never sends its secret. */
let localKey:
  | {
      profile: string;
      wallet: string;
      signer: Keypair;
      timer: ReturnType<typeof setTimeout>;
    }
  | undefined;
const keyListeners = new Set<() => void>();

export function subscribeMobileTradingKey(listener: () => void) {
  keyListeners.add(listener);
  return () => {
    keyListeners.delete(listener);
  };
}

export function clearMobileTradingKey() {
  if (!localKey) return;
  clearTimeout(localKey.timer);
  localKey = undefined;
  for (const notify of keyListeners) notify();
}

export function mobileTradingKey(profile: string, wallet: MobileTrading) {
  if (
    localKey?.profile !== profile ||
    localKey.wallet !== wallet.wallet ||
    localKey.signer.publicKey.toBase58() !== wallet.session ||
    wallet.sessionExpiresAt <= wallet.chainTime
  )
    return undefined;
  return localKey.signer;
}

export function rememberMobileTradingKey(
  profile: string,
  wallet: MobileTrading,
  signer: Keypair,
) {
  clearMobileTradingKey();
  // The program enforces the earlier on-chain expiry even if a tab is suspended.
  localKey = {
    profile,
    wallet: wallet.wallet,
    signer,
    timer: setTimeout(clearMobileTradingKey, 10 * 60_000),
  };
  for (const notify of keyListeners) notify();
}
