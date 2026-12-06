"use client";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionMessage,
  VersionedTransaction,
  type AddressLookupTableAccount,
  type TransactionInstruction,
} from "@solana/web3.js";
import {
  createMarketTableInstructions,
  findMarketTable,
} from "../../lib/market-lookup-table";
import { parseTokenAmount, TOKEN_PROGRAM_ID } from "../../lib/outcomia";
import { plainAmount, readableAmount } from "../../lib/market-display";
import { PROGRAM_ID } from "../../lib/solana";
import {
  COMPLEMENTARY_MATCHING_ENABLED,
  assetBalancePda,
  assetCustody,
} from "../../lib/shared";
import {
  bestFillPrice,
  buildMultiTrade,
  fullSetQuote,
  multiBookPda,
  ownBestPrice,
  multiPositionPda,
  sideOf,
  whole,
  type Side,
} from "../../lib/multi-outcome";
import { useMarketClock } from "./use-clock";
import { clubCancelInstruction } from "../../lib/club-multi-outcome";
import { departedOrder } from "../../lib/shared";
import type { MultiSession } from "./use-market";
import { useI18n } from "../preferences-provider";
import { TokenSymbol } from "../token-symbol";
import { orderSetupInstructions } from "../../lib/trading-setup";
import {
  depositShortfall,
  FUNDING_ERRORS,
  maxBuyCost,
} from "../../lib/order-funding";
import { programErrorName } from "../../lib/transactions/errors";
import { failEarly } from "../../lib/transactions/status";
import { simulationFailure } from "../../lib/transactions/provider";
import { explainSelfTrade } from "../self-trade";
export function MultiTrading({ session: s }: { session: MultiSession }) {
  const [outcome, setOutcome] = useState(0),
    [side, setSide] = useState<Side>("bid"),
    [price, setPrice] = useState(""),
    [quantity, setQuantity] = useState(""),
    [left, setLeft] = useState("");
  const now = useMarketClock(),
    { t } = useI18n();
  // Large full sets need the market's frozen lookup table (see
  // lib/market-lookup-table.ts). Only markets with six or more outcomes look.
  const [table, setTable] = useState<AddressLookupTableAccount | null>(null),
    [tableState, setTableState] = useState<
      "unneeded" | "checking" | "missing" | "ready"
    >("unneeded"),
    [tableRevision, setTableRevision] = useState(0);
  const marketKey = s.data?.key.toBase58(),
    mintKey = s.data?.market.collateralMint.toBase58(),
    outcomeCount = s.data?.market.terms.outcomeLabels.length ?? 0,
    connection = s.reader.provider.connection;
  useEffect(() => {
    if (
      !COMPLEMENTARY_MATCHING_ENABLED ||
      !marketKey ||
      !mintKey ||
      outcomeCount < 6
    ) {
      setTable(null);
      setTableState("unneeded");
      return;
    }
    let active = true;
    setTableState("checking");
    findMarketTable(
      connection,
      new PublicKey(marketKey),
      new PublicKey(mintKey),
    )
      .then((found) => {
        if (!active) return;
        setTable(found);
        setTableState(found ? "ready" : "missing");
      })
      .catch(() => {
        if (!active) return;
        setTable(null);
        setTableState("missing");
      });
    return () => {
      active = false;
    };
  }, [connection, marketKey, mintKey, outcomeCount, tableRevision]);
  // Exchange-style entry, as on binary markets: picking an outcome or side
  // fills the best price once, and either Contracts or Total can be typed;
  // the other follows, rounded down to the market's contract lot.
  const [total, setTotal] = useState<string | null>(null);
  const prefilled = useRef<string | null>(null);
  const decimals = s.data?.decimals ?? 0,
    lot = s.data?.market.terms.quantityLot;
  const best = s.data?.book
    ? bestFillPrice(
        s.data.market,
        s.data.book.book,
        s.data.book.rows,
        outcome,
        side,
        COMPLEMENTARY_MATCHING_ENABLED,
      )
    : null;
  // When that best price is the trader's own order, filling it is refused:
  // start one tick clear of it instead, so the order rests.
  const ownBest =
    s.data?.book && s.wallet
      ? ownBestPrice(
          s.data.market,
          s.data.book.book,
          s.data.book.rows,
          outcome,
          side,
          COMPLEMENTARY_MATCHING_ENABLED,
          s.wallet.publicKey,
        )
      : null;
  const clear = (() => {
    if (!ownBest || !s.data) return null;
    const { priceTick, payoutPerContract } = s.data.market.terms;
    const v = side === "bid" ? ownBest.sub(priceTick) : ownBest.add(priceTick);
    return v.gtn(0) && v.lt(payoutPerContract) ? v : null;
  })();
  const start = ownBest ? clear : best;
  const contractsFor = (amount: string, limit: string) => {
    try {
      const spend = parseTokenAmount(amount, decimals, "Total"),
        each = parseTokenAmount(limit, decimals, "Price");
      if (each.lten(0)) return "";
      const count = spend.div(each);
      return (lot?.gtn(0) ? count.sub(count.mod(lot)) : count).toString();
    } catch {
      return "";
    }
  };
  useEffect(() => {
    const key = `${marketKey}:${outcome}:${side}`;
    if (!start || prefilled.current === key) return;
    prefilled.current = key;
    const filled = plainAmount(start, decimals);
    setPrice(filled);
    if (total !== null) setQuantity(contractsFor(total, filled));
    // Only a market, outcome or side change triggers a new fill.
  }, [marketKey, outcome, side, start?.toString(), decimals]);
  let orderValue = "";
  try {
    orderValue = plainAmount(
      parseTokenAmount(price, decimals, "Price").mul(whole(quantity)),
      decimals,
    );
  } catch {}
  const d = s.data;
  if (!d) return null;
  const ready = !!s.signed && !!s.wallet && !s.busy && !s.loading;
  // Why the order button can't be used right now; a disabled button alone
  // looks like nothing happened.
  const blocked = s.busy
    ? t("Preparing your order. Approve it in your wallet when it asks.")
    : !s.wallet
      ? t(
          "Connect a wallet that can sign transactions to place orders.",
        )
      : s.loading
        ? t("Loading the market…")
        : !d.book
          ? t("This market's order book is not set up yet.")
          : "";
  const trading =
    "open" in d.market.status && now < d.market.terms.closeTs.toNumber();
  const rows =
    d.book?.rows.filter((r) => r.account.outcome[0] === outcome) ?? [];
  const mine = rows.filter((r) =>
    r.account.owner.equals(s.wallet?.publicKey ?? PROGRAM_ID),
  );
  // Every outcome: a full set also needs the other outcomes' queue heads.
  const departed = (d.book?.rows ?? []).filter(
    (r) =>
      departedOrder(d.club?.trading, r.account) &&
      !r.account.owner.equals(s.wallet?.publicKey ?? PROGRAM_ID),
  );
  const sorted = [...rows].sort(
    (a, b) =>
      sideOf(a.account).localeCompare(sideOf(b.account)) ||
      a.account.price.cmp(b.account.price) ||
      a.account.orderId.cmp(b.account.orderId),
  );
  // Liquidity reachable through every other outcome's best order (full set).
  const fullSetText =
    COMPLEMENTARY_MATCHING_ENABLED && d.book
      ? (["bid", "ask"] as const)
          .map((q) => {
            const quote = fullSetQuote(
              d.market,
              d.book!.book,
              outcome,
              q,
              d.book!.rows,
            );
            if (!quote) return null;
            const text = t(
              q === "bid"
                ? "Buy via other outcomes: {price} × {quantity}"
                : "Sell via other outcomes: {price} × {quantity}",
              {
                price: readableAmount(quote.price, d.decimals),
                quantity: quote.quantity.toString(),
              },
            );
            // These are the other outcomes' best orders; yours can't fill you.
            return s.wallet &&
              quote.makers.some((k) => k.equals(s.wallet!.publicKey))
              ? `${text} ${t("(includes your orders)")}`
              : text;
          })
          .filter(Boolean)
          .join(" · ")
      : "";
  return (
    <section aria-labelledby="multi-trade">
      <h2 id="multi-trade">{t("Trade")}</h2>
      <div
        className="multi-outcomes"
        role="radiogroup"
        aria-label={t("Outcome")}
      >
        {d.market.terms.outcomeLabels.map((label, i) => (
          <label key={i} className="multi-outcome-chip">
            <input
              type="radio"
              name="multi-trade-outcome"
              value={i}
              checked={outcome === i}
              disabled={s.busy}
              onChange={() => setOutcome(i)}
            />
            <span>{label}</span>
          </label>
        ))}
      </div>
      <div className="multi-grid">
        <div className="multi-card">
          <h3>
            {t("Order book")}
            {!trading && (
              <span className="ui-badge multi-book-closed">{t("Closed")}</span>
            )}
          </h3>
          <div className="multi-scroll">
            <table>
              <thead>
                <tr>
                  <th>{t("Side")}</th>
                  <th>{t("Price")}</th>
                  <th>{t("Contracts")}</th>
                </tr>
              </thead>
              <tbody>
                {sorted.map((r) => (
                  <tr
                    key={r.publicKey.toBase58()}
                    data-side={sideOf(r.account)}
                  >
                    <td>
                      {t(sideOf(r.account) === "bid" ? "Buy" : "Sell")}
                      {s.wallet &&
                        r.account.owner.equals(s.wallet.publicKey) && (
                          <span className="ui-badge multi-yours">
                            {t("You")}
                          </span>
                        )}
                    </td>
                    <td>{readableAmount(r.account.price, d.decimals)}</td>
                    <td>{r.account.remainingQuantity.toString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {rows.length === 0 && (
            <p>{t("No resting orders for this outcome.")}</p>
          )}
          {trading && fullSetText && (
            <p className="multi-full-set">{fullSetText}</p>
          )}
          {trading && tableState === "missing" && (
            <p className="multi-full-set">
              {t(
                "Full sets across this many outcomes need a one-time lookup table for this market (about 0.003 SOL rent, never refunded).",
              )}{" "}
              <button
                type="button"
                disabled={s.busy || !s.wallet}
                onClick={() =>
                  void s
                    .send(async () => {
                      if (!s.wallet) throw new Error("Connect a wallet.");
                      const slot = await connection.getSlot("finalized");
                      const { instructions } = createMarketTableInstructions(
                        s.wallet.publicKey,
                        d.key,
                        d.market.collateralMint,
                        slot,
                      );
                      return new Transaction().add(...instructions);
                    })
                    .then((ok) => ok && setTableRevision((v) => v + 1))
                }
              >
                {t("Enable large full-set fills")}
              </button>
            </p>
          )}
        </div>
        <div className="multi-card">
          <h3>{t("Limit order")}</h3>
          {!trading ? (
            <p className="multi-closed-note">
              {t("Trading has closed. You can still cancel open orders.")}
            </p>
          ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void (async () => {
                let unsubmitted: string | null = null;
                const confirmed = await s.send(async () => {
                  if (!s.signed || !s.wallet || !d.book)
                    throw new Error("Initialize the market book first.");
                  // A first order also creates the position and the balance.
                  const setup = await orderSetupInstructions(
                    s.signed,
                    s.wallet.publicKey,
                    {
                      mints: [d.market.collateralMint],
                      position: {
                        kind: d.club ? "club-multi" : "multi",
                        market: d.key,
                      },
                    },
                  );
                  const owner = s.wallet.publicKey,
                    signed = s.signed,
                    book = d.book,
                    limit = parseTokenAmount(price, d.decimals, "Price"),
                    amount = whole(quantity);
                  const build = async (prefix: TransactionInstruction[]) => {
                    const plan = await buildMultiTrade(
                      signed,
                      d.key,
                      d.market,
                      book.book,
                      book.rows,
                      owner,
                      outcome,
                      side,
                      limit,
                      amount,
                      d.feeBps,
                      COMPLEMENTARY_MATCHING_ENABLED,
                      prefix,
                      table,
                      d.club?.trading ?? null,
                    );
                    const instructions = [
                      ...prefix,
                      ...plan.transaction.instructions,
                    ];
                    if (!plan.lookupTable)
                      return {
                        plan,
                        tx: new Transaction().add(...instructions),
                      };
                    const { blockhash } =
                      await connection.getLatestBlockhash("confirmed");
                    return {
                      plan,
                      tx: new VersionedTransaction(
                        new TransactionMessage({
                          payerKey: owner,
                          recentBlockhash: blockhash,
                          instructions,
                        }).compileToV0Message([plan.lookupTable]),
                      ),
                    };
                  };
                  let built = await build(setup).catch((e: unknown) => {
                    throw explainSelfTrade(e, t, d.decimals);
                  });
                  // Short of free collateral: deposit the gap from the wallet
                  // in this same transaction instead of failing.
                  const failure = await simulationFailure(
                    connection,
                    owner,
                    built.tx,
                  );
                  if (
                    failure &&
                    side === "ask" &&
                    FUNDING_ERRORS.has(programErrorName(failure) ?? "")
                  )
                    throw failEarly({
                      message: t(
                        "You don't hold enough contracts of this outcome to sell that many.",
                      ),
                      code: programErrorName(failure) ?? undefined,
                      detail: failure.logs.join("\n"),
                    });
                  if (
                    failure &&
                    FUNDING_ERRORS.has(programErrorName(failure) ?? "")
                  ) {
                    const top = await depositShortfall(
                      signed,
                      owner,
                      d.market.collateralMint,
                      maxBuyCost({
                        price: limit,
                        quantity: amount,
                        feeBps: d.feeBps,
                      }),
                    );
                    if (!top.instruction)
                      throw failEarly({
                        // A zero gap means the free balance covers this
                        // order, so the wallet is not the problem.
                        message: top.walletShort.isZero()
                          ? t(
                              "Your free balance of {value0} {value1} covers this order, but the program rejected it ({value2}). Refresh and try again.",
                              {
                                value0: readableAmount(top.free, d.decimals),
                                value1:
                                  d.metadata?.quoteSymbol ?? t("collateral"),
                                value2: programErrorName(failure) ?? "",
                              },
                            )
                          : t(
                              "Not enough {value0}: add {value1} more to your wallet for this order.",
                              {
                                value0:
                                  d.metadata?.quoteSymbol ?? t("collateral"),
                                value1: readableAmount(
                                  top.walletShort,
                                  d.decimals,
                                ),
                              },
                            ),
                        code: programErrorName(failure) ?? undefined,
                        detail: failure.logs.join("\n"),
                      });
                    built = await build([...setup, top.instruction]);
                  }
                  unsubmitted = built.plan.remaining.isZero()
                    ? ""
                    : built.plan.remaining.toString();
                  return built.tx;
                });
                if (confirmed && unsubmitted !== null) {
                  setTotal(null);
                  setQuantity(unsubmitted);
                  setLeft(
                    unsubmitted
                      ? t(
                          "{count} contracts remain unsubmitted. Refresh and explicitly retry.",
                          { count: unsubmitted },
                        )
                      : "",
                  );
                }
              })();
            }}
          >
            <div
              className="multi-segment"
              role="radiogroup"
              aria-label={t("Side")}
            >
              {(["bid", "ask"] as const).map((v) => (
                <label key={v} data-side={v}>
                  <input
                    type="radio"
                    name="multi-trade-side"
                    value={v}
                    checked={side === v}
                    disabled={s.busy}
                    onChange={() => setSide(v)}
                  />
                  <span>{t(v === "bid" ? "Buy" : "Sell")}</span>
                </label>
              ))}
            </div>
            <label>
              {t("Limit price ({symbol})", {
                symbol: d.metadata?.quoteSymbol ?? t("collateral"),
              })}
              <input
                required
                inputMode="decimal"
                disabled={s.busy}
                value={price}
                onChange={(e) => {
                  setPrice(e.target.value);
                  if (total !== null)
                    setQuantity(contractsFor(total, e.target.value));
                }}
              />
            </label>
            {ownBest && (
              <p className="multi-order-hint">
                {t(
                  side === "bid"
                    ? "At {price} or more this would fill your own orders, so the price starts below it."
                    : "At {price} or less this would fill your own orders, so the price starts above it.",
                  { price: readableAmount(ownBest, d.decimals) },
                )}
              </p>
            )}
            <label>
              {t("Contracts (multiples of {lot})", {
                lot: d.market.terms.quantityLot.toString(),
              })}
              <input
                required
                inputMode="numeric"
                disabled={s.busy}
                value={quantity}
                onChange={(e) => {
                  setTotal(null);
                  setQuantity(e.target.value);
                }}
              />
            </label>
            <label>
              {t(
                side === "bid"
                  ? "Total to spend ({value0})"
                  : "Total to receive ({value0})",
                { value0: d.metadata?.quoteSymbol ?? t("collateral") },
              )}
              <input
                inputMode="decimal"
                disabled={s.busy}
                value={total ?? orderValue}
                onChange={(e) => {
                  setTotal(e.target.value);
                  setQuantity(contractsFor(e.target.value, price));
                }}
              />
            </label>
            <p>
              {t(
                "Taker fee: {fee}%. Maker orders pay no fee. Fills execute at maker prices; any safe remainder rests at your limit.",
                { fee: d.feeBps / 100 },
              )}
            </p>
            {/* A first order creates the trading balance itself, so a
                missing balance does not block it. */}
            <button disabled={!ready || !trading || !d.book}>
              {t("Review in wallet")}
            </button>
            {blocked && (
              <p className="multi-order-hint" role="status">
                {blocked}
              </p>
            )}
            {left && s.signature && <p role="status">{left}</p>}
          </form>
          )}
        </div>
      </div>
      {/* What the trader can spend, with the way to add more right beside it.
          Hidden once trading has closed: there is nothing left to spend on. */}
      {trading && (
      <div
        className={`multi-balance${d.cash && d.cash.free.isZero() ? " multi-balance-empty" : ""}`}
      >
        <div>
          <span className="multi-balance-label">{t("Available to trade")}</span>
          <strong className="multi-balance-amount">
            {d.cash ? readableAmount(d.cash.free, d.decimals) : "—"}{" "}
            {d.metadata?.quoteSymbol && (
              <TokenSymbol symbol={d.metadata.quoteSymbol} />
            )}
          </strong>
          {!d.cash ? (
            <span className="multi-balance-hint">
              {t("Set up your trading account in Wallet to deposit.")}
            </span>
          ) : d.cash.free.isZero() ? (
            <span className="multi-balance-hint">
              {t("Add collateral to place orders.")}
            </span>
          ) : null}
        </div>
        <div className="multi-balance-actions">
          {d.cash && (
            <a
              className="ui-btn ui-btn-primary"
              href="#multi-funds"
              onClick={(e) => {
                // Open the deposit panel on this page instead of leaving it.
                const panel = document.getElementById("multi-funds");
                if (panel instanceof HTMLDetailsElement) {
                  e.preventDefault();
                  panel.open = true;
                  panel.scrollIntoView({ behavior: "smooth", block: "start" });
                }
              }}
            >
              {t("Deposit")}
            </a>
          )}
          <Link className="ui-btn" href="/wallet">
            {t("Wallet →")}
          </Link>
        </div>
      </div>
      )}
      {mine.length > 0 && (
        <h3 className="multi-orders-title">{t("Your open orders")}</h3>
      )}
      {mine.map((r) => (
          <p key={r.publicKey.toBase58()}>
            {t(
              sideOf(r.account) === "bid"
                ? "Buy {quantity} at {price}"
                : "Sell {quantity} at {price}",
              {
                quantity: r.account.remainingQuantity.toString(),
                price: readableAmount(r.account.price, d.decimals),
              },
            )}{" "}
            <button
              disabled={!ready}
              onClick={() =>
                void s.send(async () => {
                  if (!s.signed || !s.wallet)
                    throw new Error("Connect a wallet.");
                  if (d.club)
                    return new Transaction().add(
                      await clubCancelInstruction(
                        s.signed,
                        s.wallet.publicKey,
                        d.key,
                        d.market.collateralMint,
                        d.club.trading,
                        r,
                      ),
                      await s.signed.methods
                        .closeFinishedMultiOutcomeOrder()
                        .accountsStrict({
                          order: r.publicKey,
                          owner: s.wallet.publicKey,
                        })
                        .instruction(),
                    );
                  return new Transaction().add(
                    await s.signed.methods
                      .cancelMultiOutcomeOrder()
                      .accountsStrict({
                        owner: s.wallet.publicKey,
                        market: d.key,
                        book: multiBookPda(d.key),
                        order: r.publicKey,
                        cash: assetBalancePda(
                          s.wallet.publicKey,
                          d.market.collateralMint,
                        ),
                        position: multiPositionPda(d.key, s.wallet.publicKey),
                        previous: r.account.previous ?? PROGRAM_ID,
                        next: r.account.next ?? PROGRAM_ID,
                      })
                      .instruction(),
                    // Return the order's rent in the same transaction.
                    await s.signed.methods
                      .closeFinishedMultiOutcomeOrder()
                      .accountsStrict({
                        order: r.publicKey,
                        owner: s.wallet.publicKey,
                      })
                      .instruction(),
                  );
                })
              }
            >
              {t("Cancel")}
            </button>
          </p>
        ))}
      {departed.length > 0 && (
        <>
          <h3 className="multi-orders-title">
            {t("Orders from wallets that left the club")}
          </h3>
          <p className="multi-balance-hint">
            {t(
              "They can't fill and block the queue. Anyone can cancel them; the funds go back to their owner.",
            )}
          </p>
          {departed.map((r) => (
            <p key={r.publicKey.toBase58()}>
              {d.market.terms.outcomeLabels[r.account.outcome[0]]}:{" "}
              {t(
                sideOf(r.account) === "bid"
                  ? "Buy {quantity} at {price}"
                  : "Sell {quantity} at {price}",
                {
                  quantity: r.account.remainingQuantity.toString(),
                  price: readableAmount(r.account.price, d.decimals),
                },
              )}{" "}
              <button
                disabled={!ready}
                onClick={() =>
                  void s.send(async () => {
                    if (!s.signed || !s.wallet || !d.club)
                      throw new Error("Connect a wallet.");
                    return new Transaction().add(
                      await clubCancelInstruction(
                        s.signed,
                        s.wallet.publicKey,
                        d.key,
                        d.market.collateralMint,
                        d.club.trading,
                        r,
                      ),
                    );
                  })
                }
              >
                {t("Cancel")}
              </button>
            </p>
          ))}
        </>
      )}
    </section>
  );
}
