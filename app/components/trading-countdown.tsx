"use client";
/** "Trading closes in 3h 12m 05s", ticking every second, then "Trading
 * closed". Renders nothing when `closeTs` is missing. */
import { useEffect, useState } from "react";
import { useI18n } from "./preferences-provider";
import { clockCountdown } from "../lib/market-countdown";

const nowSeconds = () => Math.floor(Date.now() / 1000);

export function TradingCountdown({
  closeTs,
  className,
}: {
  /** Unix seconds. */
  closeTs: number;
  className?: string;
}) {
  const { t } = useI18n();
  // Rendered on the client only after mount, so server and client agree.
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    setNow(nowSeconds());
    const timer = setInterval(() => setNow(nowSeconds()), 1000);
    return () => clearInterval(timer);
  }, []);
  if (now === null || !Number.isFinite(closeTs)) return null;
  const left = clockCountdown(closeTs - now);
  return (
    <span
      className={`trading-countdown${left ? "" : " trading-countdown-closed"}${className ? ` ${className}` : ""}`}
      role="timer"
      aria-live="off"
    >
      {left ? (
        <>
          {t("Trading closes in")}{" "}
          <strong className="trading-countdown-clock">{left}</strong>
        </>
      ) : (
        t("Trading closed")
      )}
    </span>
  );
}
