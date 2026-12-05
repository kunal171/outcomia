"use client";
import { useI18n } from "../preferences-provider";
import { INDEXER_ENABLED } from "../../lib/graphql/client";
import { getMarketTraders } from "../../lib/graphql/social";
import { traderResult, type TradersResult } from "../../lib/market-results";
import { formatAtoms, TraderName, useQuietData } from "./social-ui";

/** "Top traders" tab on a prediction market: who traded it most and what
 * they hold. Once a result is proposed, what each trader would win if it
 * stands; once final, what they won. */
export function MarketTraders({
  market,
  decimals,
  symbol,
  result,
}: {
  market: string;
  decimals: number;
  symbol: string;
  result?: TradersResult | null;
}) {
  const { t } = useI18n();
  const rows = useQuietData(() => getMarketTraders(market, 50), [market]);
  if (!INDEXER_ENABLED)
    return (
      <p className="lb-empty">
        {t("Top traders need the indexer, which is off in this deployment.")}
      </p>
    );
  if (rows.error && !rows.data)
    return (
      <p role="alert">{t("Top traders could not load. Try again shortly.")}</p>
    );
  if (!rows.data) return <p role="status">{t("Loading…")}</p>;
  if (rows.data.length === 0)
    return <p className="lb-empty">{t("No trades in this market yet.")}</p>;

  const holding = (r: (typeof rows.data)[number]) =>
    r.holdings.length === 0
      ? "—"
      : r.holdings
          .map(
            (h) =>
              `${Number(h.contracts).toLocaleString()} ${h.label ?? h.outcome}`,
          )
          .join(" · ");
  const money = (atoms: bigint | string) => (
    <>
      {formatAtoms(String(atoms), decimals)}
      <small> {symbol}</small>
    </>
  );

  if (result) {
    // Best result first: how much each trader won, or would win.
    const ranked = rows.data
      .map((r) => ({
        r,
        ...traderResult(r.holdings, r.netCash, result.payouts),
      }))
      .sort((a, b) => {
        // By net result; by payout when the indexer can't give net cash.
        const x = a.net ?? a.payout,
          y = b.net ?? b.payout;
        return x === y
          ? Number(BigInt(b.r.volume) - BigInt(a.r.volume))
          : x < y
            ? 1
            : -1;
      });
    return (
      <div className="lb-table-wrap market-traders">
        <p className="market-traders-result">
          {result.final
            ? t("Result: {value0}.", { value0: result.label })
            : t(
                "Proposed result: {value0}. These amounts become final if it stands after the review and dispute window.",
                { value0: result.label },
              )}
        </p>
        <table className="lb-table">
          <thead>
            <tr>
              <th scope="col">#</th>
              <th scope="col">{t("Trader")}</th>
              <th scope="col" className="lb-num">
                {t("Volume")}
              </th>
              <th scope="col" className="lb-num market-traders-holding">
                {t("Holding")}
              </th>
              <th scope="col" className="lb-num">
                {result.final ? t("Won") : t("Would win")}
              </th>
              <th scope="col" className="lb-num">
                {result.final ? t("Profit") : t("Would net")}
              </th>
            </tr>
          </thead>
          <tbody>
            {ranked.map(({ r, payout, net }, i) => (
              <tr key={r.wallet}>
                <td className="lb-rank">{i + 1}</td>
                <td>
                  <TraderName wallet={r.wallet} profile={r.profile} />
                </td>
                <td className="lb-num">{money(r.volume)}</td>
                <td className="lb-num market-traders-holding">{holding(r)}</td>
                <td className="lb-num">
                  {payout > BigInt(0) ? money(payout) : "—"}
                </td>
                <td className="lb-num">
                  {net === null ? (
                    "—"
                  ) : (
                    <span className={net >= BigInt(0) ? "lb-up" : "lb-down"}>
                      {net > BigInt(0) ? "+" : ""}
                      {money(net)}
                    </span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }

  return (
    <div className="lb-table-wrap market-traders">
      <table className="lb-table">
        <thead>
          <tr>
            <th scope="col">#</th>
            <th scope="col">{t("Trader")}</th>
            <th scope="col" className="lb-num">
              {t("Volume")}
            </th>
            <th scope="col" className="lb-num market-traders-holding">
              {t("Holding")}
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.data.map((r) => (
            <tr key={r.wallet}>
              <td className="lb-rank">{r.rank}</td>
              <td>
                <TraderName wallet={r.wallet} profile={r.profile} />
              </td>
              <td className="lb-num">{money(r.volume)}</td>
              <td className="lb-num market-traders-holding">{holding(r)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
