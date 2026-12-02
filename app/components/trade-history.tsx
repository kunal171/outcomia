"use client";
/** Completed trades. An order that fills at once never rests in a book, so it
 * leaves no order account and shows only here. */
import { Pagination, usePage } from "./pagination";
import Link from "next/link";
import { useI18n } from "./preferences-provider";
import { INDEXER_ENABLED } from "../lib/graphql/client";
import { getTraderStats } from "../lib/graphql/social";
import { tradeHref, tradesFromFills } from "../lib/trade-history";
import { transactionExplorerUrl } from "../lib/outcomia";
import {
  formatAtoms,
  shortAddress,
  tokenLabel,
  useQuietData,
} from "./social/social-ui";

export function TradeHistory({ wallet }: { wallet: string }) {
  const { t } = useI18n();
  const { data, error, loading } = useQuietData(
    () => getTraderStats(wallet),
    ["trade-history", wallet],
  );
  const trades = data ? tradesFromFills(data.recentTrades) : [];
  const tradePage = usePage(trades, "");
  if (!INDEXER_ENABLED) return null;
  const decimals = new Map(data?.perMint.map((m) => [m.mint, m.decimals]));
  return (
    <section className="orders-ledger multi-orders-ledger" id="trades">
      <h2 className="orders-section-title">{t("Trade history")}</h2>
      {error && (
        <p className="transaction-message transaction-error" role="alert">
          {t(error)}
        </p>
      )}
      {loading && !data && (
        <p className="orders-empty" role="status">
          {t("Loading…")}
        </p>
      )}
      {data && trades.length === 0 && (
        <p className="orders-empty">{t("No trades yet.")}</p>
      )}
      {trades.length > 0 && (
        <div className="orders-table-scroll" id="trade-history-list">
          <table className="orders-table">
            <caption className="sr-only">{t("Trade history")}</caption>
            <thead>
              <tr>
                {[
                  "Market",
                  "Side",
                  "Price",
                  "Quantity",
                  "Time",
                  "Transaction",
                ].map((label) => (
                  <th scope="col" key={label}>
                    {t(label)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {tradePage.slice.map((trade, i) => {
                const unit = trade.mint ? decimals.get(trade.mint) : null;
                return (
                  <tr key={i}>
                    <td>
                      <Link
                        className="orders-market-link"
                        href={tradeHref(trade)}
                      >
                        {trade.title || shortAddress(trade.market)}
                      </Link>
                      <small>
                        {trade.kind === "SPOT"
                          ? t("Spot")
                          : (trade.outcomeLabel ?? trade.outcome)}
                      </small>
                    </td>
                    <td>
                      <span
                        className={trade.bought ? "orders-buy" : "orders-sell"}
                      >
                        {trade.bought ? t("Buy") : t("Sell")}
                      </span>
                    </td>
                    <td>
                      {unit != null && trade.mint
                        ? `${formatAtoms(trade.price, unit, unit)} ${tokenLabel(trade.mint)}`
                        : "—"}
                    </td>
                    {/* Spot sizes need the base token's decimals, which fills lack. */}
                    <td>
                      {trade.kind === "BINARY" || trade.kind === "MULTI"
                        ? formatAtoms(String(trade.quantity), 0)
                        : "—"}
                    </td>
                    <td>
                      {trade.blockTime
                        ? new Date(
                            Number(trade.blockTime) * 1000,
                          ).toLocaleString()
                        : "—"}
                    </td>
                    <td>
                      <a
                        href={transactionExplorerUrl(trade.signature)}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        {shortAddress(trade.signature)}
                      </a>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <Pagination
        page={tradePage.page}
        pages={tradePage.pages}
        total={tradePage.total}
        size={tradePage.size}
        onPage={tradePage.setPage}
        targetId="trade-history-list"
      />
    </section>
  );
}
