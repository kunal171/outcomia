/** Exact USD arithmetic for P&L. Prices are decimal strings; amounts are
 * integer atom strings with their token decimals. */
export type Price = {
  usd: string;
  source: "fixed" | "coingecko" | "pyth";
  publishTime?: number;
};

/** Pyth's integer price and exponent as an exact decimal string. */
export function pythDecimal(price: string, expo: number): string {
  if (!/^-?\d+$/.test(price) || !Number.isInteger(expo))
    throw new Error("Invalid Pyth price");
  const negative = price.startsWith("-");
  const digits = negative ? price.slice(1) : price;
  if (expo >= 0) return (negative ? "-" : "") + digits + "0".repeat(expo);
  const places = -expo;
  const padded = digits.padStart(places + 1, "0");
  const whole = padded.slice(0, -places);
  const frac = padded.slice(-places).replace(/0+$/, "");
  return (negative ? "-" : "") + whole + (frac ? `.${frac}` : "");
}

/** Provider timestamps are Unix seconds, with a small allowance for clock skew. */
export function isFreshQuote(
  publishTime: unknown,
  nowSeconds: number,
  maxAgeSeconds = 300,
): publishTime is number {
  return typeof publishTime === "number" && Number.isSafeInteger(publishTime) &&
    publishTime > 0 && publishTime <= nowSeconds + 30 &&
    nowSeconds - publishTime <= maxAgeSeconds;
}

/** Latest valid prices in a Hermes response, by feed ID. */
export function parseHermes(
  body: unknown,
  nowSeconds: number,
  maxAgeSeconds = 300,
): Record<string, Price> {
  const parsed = (body as { parsed?: unknown[] })?.parsed;
  if (!Array.isArray(parsed)) throw new Error("Invalid Hermes response");
  const prices: Record<string, Price> = {};
  for (const row of parsed) {
    const r = (row ?? {}) as { id?: unknown; price?: Record<string, unknown> };
    const p = r.price ?? {};
    const { price, expo, publish_time: publishTime } = p;
    if (typeof r.id !== "string" || !/^(?:0x)?[0-9a-f]{64}$/i.test(r.id) ||
        typeof price !== "string" || !/^[1-9]\d{0,18}$/.test(price) ||
        typeof expo !== "number" || !Number.isInteger(expo) || Math.abs(expo) > 32 ||
        !isFreshQuote(publishTime, nowSeconds, maxAgeSeconds)) continue;
    const id = `0x${r.id.toLowerCase().replace(/^0x/, "")}`;
    if ((prices[id]?.publishTime ?? 0) >= publishTime) continue;
    prices[id] = { usd: pythDecimal(price, expo), source: "pyth", publishTime };
  }
  return prices;
}

const SCALE = 8;
function scaled(decimal: string): bigint {
  const [whole, frac = ""] = decimal.split(".");
  return BigInt(whole + frac.padEnd(SCALE, "0").slice(0, SCALE));
}

/** Atoms × price as USD micro-cents (1e-8 USD), truncated toward zero. */
export function atomsToUsd8(
  atoms: string,
  decimals: number,
  usd: string,
): bigint {
  return (BigInt(atoms) * scaled(usd)) / BigInt(10) ** BigInt(decimals);
}

/** USD (1e-8 units) as a dollar string with 2 decimals, rounded half away from zero. */
export function formatUsd8(value: bigint): string {
  const negative = value < BigInt(0);
  const abs = negative ? -value : value;
  const cents = (abs + BigInt(500000)) / BigInt(1000000);
  const s = cents.toString().padStart(3, "0");
  return `${negative && cents > BigInt(0) ? "-" : ""}${s.slice(0, -2)}.${s.slice(-2)}`;
}

export type PnlRow = {
  chain: "solana" | "canton";
  /** Price key: `solana:<mint>` or `canton:<instrument id>`. */
  asset: string;
  label: string;
  decimals: number;
  /** Realized and unrealized P&L in atoms (may be negative). */
  realized: string;
  unrealized: string;
};

/** Per-asset P&L converted to USD and summed. Assets without a price are
 * returned separately and left out of the total. */
export function combinePnl(rows: PnlRow[], prices: Record<string, Price>) {
  const priced: (PnlRow & { usd: string; price: Price })[] = [];
  const unpriced: PnlRow[] = [];
  let total = BigInt(0);
  for (const row of rows) {
    const price = prices[row.asset];
    if (!price) {
      unpriced.push(row);
      continue;
    }
    const usd =
      atomsToUsd8(row.realized, row.decimals, price.usd) +
      atomsToUsd8(row.unrealized, row.decimals, price.usd);
    total += usd;
    priced.push({ ...row, usd: formatUsd8(usd), price });
  }
  return { totalUsd: formatUsd8(total), priced, unpriced };
}
