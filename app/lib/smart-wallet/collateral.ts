import { callWalletAuth } from "../auth/client";
import { sponsoredApproval, type ApprovalOptions } from "./approval";

export type TradingCollateral = {
  initialized: boolean;
  nonce: string;
  freeAtoms: string;
  lockedAtoms: string;
  walletAtoms: string;
  hybrid: boolean;
  sponsorEnabled: boolean;
  pending: boolean;
};

const path = "smart-wallet/collateral";

export function readTradingCollateral(signal?: AbortSignal) {
  return callWalletAuth<TradingCollateral>(path, undefined, signal, 8_000);
}

/** Empty amount requests setup. Deposits bind the raw amount to the exact CPI. */
export async function moveTradingCollateral(amountAtoms?: string) {
  const request = { amountAtoms };
  const options = await callWalletAuth<ApprovalOptions & { nonce: string }>(path + "/options", request);
  const proof = await sponsoredApproval(options, 3, BigInt(options.nonce));
  await callWalletAuth<{ pending: boolean }>(path, { ...request, proof }, undefined, 12_000);
  return options.nonce;
}
