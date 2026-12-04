"use client";
import { TokenSymbol } from "../token-symbol";
import { useI18n } from "../preferences-provider";

import type { ReactNode } from "react";
import type { BN } from "@anchor-lang/core";
import { predictionTime } from "../../lib/prediction";
import { predictionCloseLabel } from "../../lib/prediction-display";
import { TradingCountdown } from "../trading-countdown";

/** The question leads; status, settlement unit and deadline share one quiet
 * header. Shared by binary and multi-outcome markets so both pages match. */
export function PredictionMarketOverview({
  closeTs,
  name,
  symbol,
  status,
  loading,
  onRefresh,
  guide,
  tag,
  facts = [],
}: {
  closeTs: BN;
  name: string;
  symbol: string;
  status: string;
  loading: boolean;
  onRefresh: () => void;
  /** Optional help control beside refresh (the binary guide). */
  guide?: ReactNode;
  /** Optional market-type badge, e.g. "Multi-outcome". */
  tag?: string;
  /** Extra facts after payout and close time. */
  facts?: { label: string; value: ReactNode }[];
}) {
  const { t, locale } = useI18n();

  return (
    <header className="prediction-overview">
      <div className="prediction-overview-top">
        <div className="prediction-market-state">
          <span
            className="role-badge"
            data-live={status === "Open for trading"}
          >
            {status.startsWith("Resolved · ")
              ? t("Resolved · {value0}", {
                  value0: t(status.slice("Resolved · ".length)),
                })
              : t(status)}
          </span>
          <span className="prediction-network">{t("Devnet")}</span>
          {tag && <span className="ui-badge market-kind-multi">{t(tag)}</span>}
        </div>
        <div className="prediction-overview-actions">
          {guide}
          <button
            type="button"
            className="prediction-refresh"
            aria-label={t("Refresh market")}
            title={t("Refresh market")}
            disabled={loading}
            onClick={onRefresh}
          >
            <span
              aria-hidden="true"
              className={loading ? "prediction-refreshing" : undefined}
            >
              ↻
            </span>
          </button>
        </div>
      </div>
      <h1>{name}</h1>
      {status === "Open for trading" && (
        <TradingCountdown
          className="prediction-countdown"
          closeTs={closeTs.toNumber()}
        />
      )}
      <dl className="prediction-facts">
        <div>
          <dt>{t("Winning payout")}</dt>
          <dd>
            1 <TokenSymbol symbol={symbol} /> <span>{t("/ contract")}</span>
          </dd>
        </div>
        <div>
          <dt>{t("Closes")}</dt>
          <dd title={predictionTime(closeTs)}>
            {predictionCloseLabel(closeTs, locale)}
          </dd>
        </div>
        {facts.map((fact) => (
          <div key={fact.label}>
            <dt>{t(fact.label)}</dt>
            <dd>{fact.value}</dd>
          </div>
        ))}
      </dl>
    </header>
  );
}
