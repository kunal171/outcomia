/** Exact decimal strings for prices. CoinGecko returns JSON numbers, and a
 * long-tail token's price (e.g. 2.08e-7) prints in exponent form, so every
 * price is turned into a plain decimal string before it is compared. */

const DECIMAL = /^\d+(\.\d+)?$/;

export function isDecimal(value: unknown): value is string {
  return typeof value === "string" && DECIMAL.test(value);
}

/** A finite, non-negative JSON number as a plain decimal string, with the
 * same digits JavaScript prints for it but no exponent. */
export function decimalFromNumber(value: number): string {
  if (!Number.isFinite(value) || value < 0)
    throw new Error("Price must be a finite, non-negative number");
  const [mantissa, exponentText] = value.toString().split("e");
  if (!exponentText) return mantissa;
  const exponent = Number(exponentText);
  const [whole, fraction = ""] = mantissa.split(".");
  const digits = whole + fraction;
  const point = whole.length + exponent;
  if (point <= 0) return `0.${"0".repeat(-point)}${digits}`;
  if (point >= digits.length) return digits + "0".repeat(point - digits.length);
  return `${digits.slice(0, point)}.${digits.slice(point)}`;
}

/** -1, 0 or 1 as `a` is below, equal to or above `b`. Both must be decimals. */
export function compareDecimal(a: string, b: string): -1 | 0 | 1 {
  if (!isDecimal(a) || !isDecimal(b)) throw new Error("Invalid decimal");
  const [aWhole, aFraction = ""] = a.split(".");
  const [bWhole, bFraction = ""] = b.split(".");
  const places = Math.max(aFraction.length, bFraction.length);
  const left = BigInt(aWhole + aFraction.padEnd(places, "0"));
  const right = BigInt(bWhole + bFraction.padEnd(places, "0"));
  return left < right ? -1 : left > right ? 1 : 0;
}

/** Signed percentage distance from `strike` to `price`, for display only. */
export function percentFrom(strike: string, price: string): number | null {
  const s = Number(strike);
  const p = Number(price);
  if (!Number.isFinite(s) || !Number.isFinite(p) || s === 0) return null;
  return ((p - s) / s) * 100;
}

/** Signed percentage distance from the current `price` to `strike`: positive
 * when the strike is above the price. For display only. */
export function strikeFromPrice(strike: string, price: string): number | null {
  const s = Number(strike);
  const p = Number(price);
  if (!Number.isFinite(s) || !Number.isFinite(p) || p === 0) return null;
  return ((s - p) / p) * 100;
}

/** A USD amount for people: thousands separators above $1, and enough
 * significant digits below it that a $0.0000021 token does not read as $0. */
export function formatUsd(value: string, locale = "en-US"): string {
  const n = Number(value);
  if (!Number.isFinite(n)) return `$${value}`;
  if (n >= 1)
    return n.toLocaleString(locale, {
      style: "currency",
      currency: "USD",
      maximumFractionDigits: n >= 1000 ? 0 : 2,
    });
  return n.toLocaleString(locale, {
    style: "currency",
    currency: "USD",
    maximumSignificantDigits: 4,
  });
}
