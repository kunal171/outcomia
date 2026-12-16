import { isCoinId } from "../coingecko/price-reference";

/** Exact asset keys support fixed test valuations or one or both live providers. */
export type PriceSource =
  | { fixed: string }
  | { coingecko: string; pyth?: string }
  | { coingecko?: undefined; pyth: string };

/** Pyth USD feed IDs, independent of the app's trading cluster. */
export const PYTH_FEEDS = {
  SOL: "0xef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d",
  BTC: "0xe62df6c8b4a85fe1a67db44dc12de5db330f7ac66b72dc658afedf0f4a415b43",
  USDC: "0xeaa020c61cc479712813461ce153894a96a6c00b21ed0cfc2798d1f9a9e9c94a",
} as const;

export const DEFAULT_PRICE_SOURCES: Record<string, PriceSource> = {
  // Wrapped SOL and mainnet USDC.
  "solana:So11111111111111111111111111111111111111112": {
    coingecko: "solana",
    pyth: PYTH_FEEDS.SOL,
  },
  "solana:EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v": {
    coingecko: "usd-coin",
    pyth: PYTH_FEEDS.USDC,
  },
  // Devnet USDC and Outcomia's registered test stablecoins.
  "solana:4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU": { fixed: "1" },
  "solana:FUU2RPtv519UtUD2apwBRUM8BT2x2Kew71AxRRLMCAbd": { fixed: "1" },
  "solana:8KRa3QwidV2yZspR3wr4p3eNzq2KtejMbU1tZUgNLdtt": { fixed: "1" },
  "solana:FggaZG7eJ5tpr2vmpNMbMCHkWkcw9n2Nhmf54g3wQwGk": {
    coingecko: "bitcoin",
    pyth: PYTH_FEEDS.BTC,
  },
  "canton:test-USD": { fixed: "1" },
};

/** Add or override sources by mint or Canton instrument. Single-provider overrides
 * inherit the other provider from the default live mapping, when available. */
export function priceSources(
  env: string | undefined,
): Record<string, PriceSource> {
  if (!env) return DEFAULT_PRICE_SOURCES;
  try {
    const extra = JSON.parse(env) as Record<string, unknown>;
    const sources = { ...DEFAULT_PRICE_SOURCES };
    for (const [key, value] of Object.entries(extra)) {
      if (!/^(solana|canton):[^\s]{1,128}$/.test(key) || !value ||
          typeof value !== "object" || Array.isArray(value)) continue;
      const v = value as Record<string, unknown>;
      if (typeof v.fixed === "string" && /^\d+(\.\d+)?$/.test(v.fixed)) {
        sources[key] = { fixed: v.fixed };
        continue;
      }
      const coin = isCoinId(v.coingecko) ? v.coingecko : undefined;
      const feed = typeof v.pyth === "string" && /^0x[0-9a-f]{64}$/.test(v.pyth)
        ? v.pyth : undefined;
      if (!coin && !feed) continue;
      const existing = sources[key];
      const live = existing && !("fixed" in existing) ? existing : undefined;
      const coingecko = coin ?? live?.coingecko;
      const pyth = feed ?? live?.pyth;
      if (coingecko) sources[key] = pyth ? { coingecko, pyth } : { coingecko };
      else if (pyth) sources[key] = { pyth };
    }
    return sources;
  } catch {
    return DEFAULT_PRICE_SOURCES;
  }
}
