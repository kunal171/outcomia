/** Time left until trading closes, for market cards: a compact span such as
 * "1d 4h", "3h 12m" or "45m". Pure: the caller supplies "now" and the locale. */
import type { Locale } from "../i18n/config";

const MINUTE = 60;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export type Countdown = { closed: true } | { closed: false; text: string };

/** One unit in its narrow form for the locale, such as "1d", "4h" or "12m". */
function unit(locale: Locale, value: number, name: "day" | "hour" | "minute") {
  return new Intl.NumberFormat(locale, {
    style: "unit",
    unit: name,
    unitDisplay: "narrow",
  }).format(value);
}

/** At most two adjacent units: days and hours, hours and minutes, or minutes. */
function span(seconds: number, locale: Locale): string {
  const days = Math.floor(seconds / DAY);
  const hours = Math.floor((seconds % DAY) / HOUR);
  const minutes = Math.floor((seconds % HOUR) / MINUTE);
  if (days > 0)
    return [
      unit(locale, days, "day"),
      hours > 0 ? unit(locale, hours, "hour") : "",
    ]
      .filter(Boolean)
      .join(" ");
  if (hours > 0)
    return [
      unit(locale, hours, "hour"),
      minutes > 0 ? unit(locale, minutes, "minute") : "",
    ]
      .filter(Boolean)
      .join(" ");
  return minutes > 0
    ? unit(locale, minutes, "minute")
    : `<${unit(locale, 1, "minute")}`;
}

/** Null when either time is not finite, so no countdown is shown. Closed once
 * the close time is no longer ahead of now. Both values are Unix seconds. */
export function closeCountdown(
  closeTs: number,
  now: number,
  locale: Locale = "en",
): Countdown | null {
  if (!Number.isFinite(closeTs) || !Number.isFinite(now)) return null;
  const remaining = Math.floor(closeTs - now);
  if (remaining <= 0) return { closed: true };
  return { closed: false, text: span(remaining, locale) };
}

/** A live countdown with seconds, such as "2d 04h 12m 05s" or "12m 05s".
 * Null once `seconds` is not positive. */
export function clockCountdown(seconds: number): string | null {
  if (!Number.isFinite(seconds) || seconds <= 0) return null;
  const s = Math.floor(seconds);
  const pad = (n: number) => String(n).padStart(2, "0");
  const days = Math.floor(s / DAY);
  const hours = Math.floor((s % DAY) / HOUR);
  const minutes = Math.floor((s % HOUR) / MINUTE);
  const rest = s % MINUTE;
  if (days > 0) return `${days}d ${pad(hours)}h ${pad(minutes)}m ${pad(rest)}s`;
  if (hours > 0) return `${hours}h ${pad(minutes)}m ${pad(rest)}s`;
  return `${minutes}m ${pad(rest)}s`;
}
