"use client";
import { useI18n } from "../preferences-provider";

import type { PredictionMarketAccount } from "../../lib/prediction";
import { predictionCloseLabel } from "../../lib/prediction-display";
import { EvidenceStatus } from "./evidence-status";

/** Evidence is public and checked against its on-chain hash; the full
 * fingerprint is secondary to the outcome and review date. */
export function PredictionResolutionSummary({
  market,
}: {
  market: PredictionMarketAccount;
}) {
  const { t, locale } = useI18n();

  if (!market.proposal)
    return <p className="prediction-empty-copy">{t("No outcome proposed.")}</p>;
  const proposal = market.proposal;
  return (
    <div className="prediction-proposal-summary">
      <dl className="prediction-rule-facts">
        <div>
          <dt>{t("Proposed outcome")}</dt>
          <dd>{t(Object.keys(proposal.outcome)[0].toUpperCase() ?? "")}</dd>
        </div>
        <div>
          <dt>{t("Review ends")}</dt>
          <dd>
            {predictionCloseLabel(
              proposal.proposedAt.add(market.resolutionDelaySeconds),
              locale,
            )}
          </dd>
        </div>
        <div>
          <dt>{t("Evidence")}</dt>
          <dd>
            <EvidenceStatus
              uri={proposal.evidenceUri}
              hash={proposal.evidenceHash}
            />
          </dd>
        </div>
      </dl>
    </div>
  );
}
