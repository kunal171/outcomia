"use client";
import { marketResult } from "../../lib/market-results";
import { TokenSymbol } from "../token-symbol";
import Link from "next/link";
import { PredictionChart } from "../prediction-chart";
import { AppHeader } from "../app-header";
import { readableAmount } from "../../lib/market-display";
import type { BN } from "@anchor-lang/core";
import {
  MULTI_OUTCOME_ENABLED,
  bestFillPrice,
  statusLabel,
  statusOf,
} from "../../lib/multi-outcome";
import { COMPLEMENTARY_MATCHING_ENABLED } from "../../lib/shared";
import { bookChance } from "../../lib/prediction-series";
import { useI18n } from "../preferences-provider";
import { useMultiMarket } from "./use-market";
import { SharedAssetFunds } from "../shared-wallet";
import { MarketTraders } from "../social/market-traders";
import { MultiTrading } from "./trading";
import { MultiPositions } from "./positions";
import { MultiFees } from "./fees";
import { MultiResolution } from "./resolution";
import { MultiOutcomeRules } from "./rules";
import { useMarketClock } from "./use-clock";
import { PredictionMarketOverview } from "../prediction/market-overview";
import { PriceReferencePanel } from "../price-reference/price-reference-panel";
import { MarketTabs } from "../market-tabs";
import { useProtocolRole } from "../protocol-role-provider";
import "./multi-outcome.css";
export function MultiOutcomeDetail({ address }: { address: string }) {
  const s = useMultiMarket(address),
    d = s.data,
    { t } = useI18n(),
    now = useMarketClock(),
    { role } = useProtocolRole();
  const symbol = d?.metadata?.quoteSymbol ?? "collateral";
  // Same status wording as binary markets.
  const status = !d
    ? ""
    : statusOf(d.market) === "open"
      ? now < d.market.terms.closeTs.toNumber()
        ? "Open for trading"
        : "Trading closed"
      : statusLabel(d.market);
  // Chances from the order book for outcomes that have not traded yet; only
  // while trading is open, since a closed book's prices are stale.
  const quotes =
    d?.book && status === "Open for trading"
      ? d.market.terms.outcomeLabels.map((_, i) => {
          const payout = Number(d.market.terms.payoutPerContract.toString());
          const at = (side: "bid" | "ask") => {
            const v: BN | null = bestFillPrice(
              d.market,
              d.book!.book,
              d.book!.rows,
              i,
              side,
              COMPLEMENTARY_MATCHING_ENABLED,
            );
            return v ? Number(v.toString()) / payout : null;
          };
          return bookChance(at("bid"), at("ask"));
        })
      : undefined;
  return (
    <div className="app-shell">
      <AppHeader />
      <main className="route-shell prediction-detail-route">
        {d?.club ? (
          <Link
            className="text-button"
            href={`/clubs/${d.club.trading.club.toBase58()}`}
          >
            ← {d.club.name}
          </Link>
        ) : (
          <Link className="text-button" href="/predictions">
            {t("← Prediction markets")}
          </Link>
        )}
        {!MULTI_OUTCOME_ENABLED && (
          <p role="status">
            {t(
              "Multi-outcome trading is awaiting deployment verification on devnet.",
            )}
          </p>
        )}
        {s.error && (
          <div className="access-card access-denied" role="alert">
            <p>{s.error}</p>
            {/* Without a loaded market there is no header refresh: retry here. */}
            {!d && (
              <button
                type="button"
                className="ui-btn"
                aria-label={t("Refresh market")}
                disabled={s.loading || !MULTI_OUTCOME_ENABLED}
                onClick={() => void s.refresh()}
              >
                {t("Refresh")}
              </button>
            )}
          </div>
        )}
        {!d && s.loading && (
          <div className="access-card">{t("Loading market…")}</div>
        )}
        {d && (
          <div className="prediction-workspace">
            <PredictionMarketOverview
              closeTs={d.market.terms.closeTs}
              name={d.metadata?.displayName ?? t("Multi-outcome market")}
              symbol={symbol}
              status={status}
              tag={d.club ? "Club multi-outcome" : "Multi-outcome"}
              loading={s.loading || !MULTI_OUTCOME_ENABLED}
              onRefresh={() => void s.refresh()}
              facts={[
                {
                  label: "Outcomes",
                  value: String(d.market.terms.outcomeLabels.length),
                },
                ...(d.club
                  ? [
                      { label: "Club", value: d.club.name },
                      {
                        label: "Access",
                        value: t(
                          d.club.trading.membersOnly
                            ? "Members only"
                            : "Public",
                        ),
                      },
                    ]
                  : []),
                {
                  label: "Minimum order",
                  value: t("{count} contracts", {
                    count: d.market.terms.quantityLot.toString(),
                  }),
                },
              ]}
            />
            <PriceReferencePanel
              marketKind="multi"
              rulesUri={d.market.terms.rulesUri}
              rulesHash={d.market.terms.rulesHash}
              closeTimestamp={d.market.terms.closeTs.toNumber()}
            />
            <MarketTabs
              initial={statusOf(d.market) === "resolved" ? "position" : "trade"}
              tabs={[
                {
                  id: "trade",
                  label: "Trade",
                  content: (
                    <>
                      <PredictionChart
                        market={address}
                        engine="MULTI_OUTCOME"
                        priceDecimals={d.decimals}
                        outcomes={d.market.terms.outcomeLabels}
                        quotes={quotes}
                      />
                      <div className="multi-outcome">
                        <MultiTrading session={s} />
                        <details id="multi-funds">
                          <summary>
                            {t("Deposit or withdraw collateral")}
                          </summary>
                          <SharedAssetFunds
                            mint={d.market.collateralMint}
                            decimals={d.decimals}
                            symbol={symbol}
                            onChanged={() => void s.refresh()}
                          />
                        </details>
                      </div>
                    </>
                  ),
                },
                {
                  id: "position",
                  label: "Your position",
                  content: (
                    <>
                      <div className="prediction-position-intro">
                        <Link className="text-button" href="/wallet">
                          {t("Wallet →")}
                        </Link>
                      </div>
                      <div className="multi-outcome">
                        <MultiPositions session={s} />
                      </div>
                    </>
                  ),
                },
                {
                  id: "rules",
                  label: "Rules & outcome",
                  content: (
                    <MultiOutcomeRules market={d.market} symbol={symbol}>
                      <div className="multi-outcome multi-resolution-column">
                        <MultiResolution session={s} />
                        <details className="multi-technical">
                          <summary>
                            {t("Technical details & on-chain references")}
                          </summary>
                          <dl>
                            <dt>{t("Market")}</dt>
                            <dd>
                              <code>{address}</code>
                            </dd>
                            <dt>{t("Resolver")}</dt>
                            <dd>
                              <code>{d.market.terms.resolver.toBase58()}</code>
                            </dd>
                            <dt>{t("Rules SHA-256")}</dt>
                            <dd>
                              <code>
                                {Buffer.from(d.market.terms.rulesHash).toString(
                                  "hex",
                                )}
                              </code>
                            </dd>
                            <dt>{t("Reserve")}</dt>
                            <dd>
                              {readableAmount(
                                d.market.backingReserve,
                                d.decimals,
                              )}{" "}
                              <TokenSymbol symbol={symbol} />
                            </dd>
                          </dl>
                        </details>
                      </div>
                    </MultiOutcomeRules>
                  ),
                },
                {
                  id: "traders",
                  label: "Top traders",
                  content: (
                    <MarketTraders
                      market={address}
                      decimals={d.decimals}
                      symbol={symbol}
                      result={marketResult(
                        d.market.finalOutcome,
                        d.market.proposal?.outcome,
                        d.market.terms.outcomeLabels,
                        BigInt(d.market.terms.payoutPerContract.toString()),
                      )}
                    />
                  ),
                },
                // Fee withdrawal is the only market administration here and
                // only the super-admin can do it, as on binary markets.
                ...(role === "super-admin"
                  ? [
                      {
                        id: "manage",
                        label: "Manage market",
                        content: (
                          <div className="multi-outcome">
                            <MultiFees session={s} />
                          </div>
                        ),
                      },
                    ]
                  : []),
              ]}
            />
          </div>
        )}
      </main>
    </div>
  );
}
