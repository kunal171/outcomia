"use client";
/** One callout: what the caller said, what taking it costs, and later the
 * result. Readable without a wallet so a shared link always opens. */
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import type { AnchorProvider, BN } from "@anchor-lang/core";
import { useAnchorWallet, useConnection } from "@solana/wallet-adapter-react";
import { Transaction } from "@solana/web3.js";
import {
  calloutPath,
  calloutState,
  calloutTerms,
  fundingInstructions,
  parseOrderId,
  planTake,
  readCallout,
  type Callout,
} from "../../lib/callouts";
import { readableAmount } from "../../lib/market-display";
import { getOutcomiaProgram } from "../../lib/outcomia";
import { predictionCloseLabel } from "../../lib/prediction-display";
import {
  assertSharedTransactionFits,
  cancelShared,
  readSharedBook,
} from "../../lib/shared";
import { AppHeader } from "../app-header";
import { useNetworkWallet } from "../network-wallet-provider";
import { NetworkHeader } from "../network-workspace";
import { PredictionResolutionSummary } from "../prediction/resolution-summary";
import { useI18n } from "../preferences-provider";
import { TestUsdcFaucet } from "../test-usdc-faucet";
import { TransactionToast } from "../transaction-toast";
import { CallerName } from "./caller-name";
import { CalloutShare } from "./share";
import { useCalloutMarket } from "./use-callout-market";

/** A contract price as whole cents of its $1 payout. */
export const cents = (price: BN, payout: BN) =>
  `${price.muln(100).div(payout).toString()}¢`;

/** `wide` pages hold lists instead of one centred card. */
export function CalloutShell({
  children,
  wide = false,
}: {
  children: React.ReactNode;
  wide?: boolean;
}) {
  const { chain } = useNetworkWallet();
  const page = wide ? "callout-page callout-page-wide" : "callout-page";
  if (chain === "solana")
    return (
      <div className="app-shell">
        <AppHeader />
        <main className={`route-shell ${page}`}>{children}</main>
      </div>
    );
  return (
    <div className="ui-standalone">
      <div className="entry-shell">
        <NetworkHeader />
        <main className={page}>{children}</main>
      </div>
    </div>
  );
}

export function CalloutView({
  market: marketAddress,
  order: orderParam,
}: {
  market: string;
  order: string;
}) {
  const { t, locale } = useI18n();
  const {
    data: m,
    error: marketError,
    refresh,
    reader,
  } = useCalloutMarket(marketAddress);
  const wallet = useAnchorWallet(),
    { connection } = useConnection(),
    { chain, openPicker } = useNetworkWallet();
  const orderId = useMemo(() => parseOrderId(orderParam), [orderParam]);
  const [callout, setCallout] = useState<Callout | null>(null),
    [loadError, setLoadError] = useState<string | null>(null),
    [revision, setRevision] = useState(0),
    [pending, setPending] = useState(false),
    [issue, setIssue] = useState<string | null>(null),
    [signature, setSignature] = useState<string | null>(null),
    [walletShort, setWalletShort] = useState<BN | null>(null),
    [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    const timer = setInterval(
      () => setNow(Math.floor(Date.now() / 1000)),
      30_000,
    );
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    let dead = false;
    if (!m || !orderId) return;
    readCallout(reader, m.key, orderId)
      .then((value) => {
        if (dead) return;
        setCallout(value);
        setLoadError(value ? null : t("This callout does not exist."));
      })
      .catch((cause) => {
        if (!dead)
          setLoadError(cause instanceof Error ? cause.message : String(cause));
      });
    return () => {
      dead = true;
    };
  }, [m, orderId, reader, revision, t]);

  const error =
    (!orderId && t("This link has an invalid order number.")) ||
    marketError ||
    loadError;
  if (error)
    return (
      <CalloutShell>
        <section className="ui-card callout-card">
          <p role="alert">{t(error)}</p>
          <Link className="ui-btn" href="/gameday/live">
            {t("See GameDay matches")}
          </Link>
        </section>
      </CalloutShell>
    );
  if (!m || !callout)
    return (
      <CalloutShell>
        <p role="status">{t("Loading callout…")}</p>
      </CalloutShell>
    );

  const { order, book } = callout;
  const symbol = m.metadata?.quoteSymbol ?? "collateral";
  const money = (atoms: BN) => `${readableAmount(atoms, m.decimals)} ${symbol}`;
  const terms = calloutTerms(order, book, m.feeBps);
  const full = calloutTerms(
    { ...order, remainingQuantity: order.quantity },
    book,
    m.feeBps,
  );
  const state = calloutState(order, m.market, now);
  const mine = !!wallet?.publicKey.equals(order.owner);
  const question = m.metadata?.displayName ?? t("Prediction market");
  const side = (o: "yes" | "no") => t(o.toUpperCase());
  const final = m.market.finalOutcome;
  const winner =
    final && ("yes" in final ? "yes" : "no" in final ? "no" : "invalid");
  const shareText = t(
    "I say {value0} on “{value1}” at {value2}. Take the other side:",
    {
      value0: side(terms.callerOutcome),
      value1: question,
      value2: cents(order.price, book.payoutPerContract),
    },
  );

  async function act(kind: "take" | "withdraw") {
    if (!wallet || !m || !callout) return;
    setPending(true);
    setIssue(null);
    setSignature(null);
    setWalletShort(null);
    try {
      const program = getOutcomiaProgram(connection, wallet);
      const snapshot = await readSharedBook(program, m.key);
      if (!snapshot) throw new Error("This market has no order book.");
      // Plan against fresh chain state, not the possibly lagging page data.
      const fresh = await readCallout(program, m.key, callout.order.orderId);
      if (!fresh) throw new Error("This callout does not exist.");
      const tx = new Transaction();
      if (kind === "withdraw")
        tx.add(
          await cancelShared(
            program,
            snapshot,
            wallet.publicKey,
            fresh.address,
          ),
        );
      else {
        const due = calloutTerms(fresh.order, fresh.book, m.feeBps);
        const funding = await fundingInstructions(
          program,
          wallet.publicKey,
          m.key,
          m.market.collateralMint,
          due.takerCost.add(due.takerFee),
        );
        if (funding.walletShort.gtn(0)) {
          setWalletShort(funding.walletShort);
          return;
        }
        tx.add(...funding.instructions);
        tx.add(
          await planTake(
            program,
            snapshot,
            wallet.publicKey,
            fresh,
            funding.instructions,
          ),
        );
      }
      assertSharedTransactionFits(tx, wallet.publicKey);
      const result = await (program.provider as AnchorProvider).sendAndConfirm(
        tx,
      );
      setSignature(result);
    } catch (cause) {
      setIssue(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setPending(false);
      setRevision((v) => v + 1);
      refresh();
    }
  }

  return (
    <CalloutShell>
      <section className="ui-card callout-card" data-state={state}>
        <p className="ui-eyebrow">
          {t("Callout")}{" "}
          <span className="ui-badge" data-state={state}>
            {t(
              {
                open: "Open",
                partly: "Partly taken",
                taken: "Taken",
                withdrawn: "Withdrawn",
                closed: "Trading closed",
                resolved: "Settled",
              }[state],
            )}
          </span>
        </p>
        <h1 className="callout-question">{question}</h1>
        <p className="callout-claim">
          {mine ? (
            t("You say")
          ) : (
            <>
              <CallerName wallet={order.owner.toBase58()} /> {t("says")}
            </>
          )}{" "}
          <strong data-outcome={terms.callerOutcome}>
            {side(terms.callerOutcome)}
          </strong>{" "}
          {t("at {value0}", {
            value0: cents(order.price, book.payoutPerContract),
          })}
        </p>

        {(state === "open" || state === "partly") && (
          <dl className="callout-terms">
            {mine ? (
              <>
                <div>
                  <dt>{t("You put in")}</dt>
                  <dd>{money(terms.callerStake)}</dd>
                </div>
                <div>
                  <dt>{t("Your friend puts in")}</dt>
                  <dd>{money(terms.takerCost)}</dd>
                </div>
                <div>
                  <dt>{t("Winner takes")}</dt>
                  <dd>{money(terms.payout)}</dd>
                </div>
              </>
            ) : (
              <>
                <div>
                  <dt>{t("Take the other side")}</dt>
                  <dd data-outcome={terms.takerOutcome}>
                    {side(terms.takerOutcome)}
                  </dd>
                </div>
                <div>
                  <dt>{t("You put in")}</dt>
                  <dd>{money(terms.takerCost)}</dd>
                </div>
                <div>
                  <dt>
                    {t("You win if {value0}", {
                      value0: side(terms.takerOutcome),
                    })}
                  </dt>
                  <dd>{money(terms.payout)}</dd>
                </div>
                <div>
                  <dt>{t("They put in")}</dt>
                  <dd>{money(terms.callerStake)}</dd>
                </div>
              </>
            )}
          </dl>
        )}
        {state === "partly" && (
          <p className="callout-note">
            {t("{value0} of {value1} contracts are still open.", {
              value0: order.remainingQuantity.toString(),
              value1: order.quantity.toString(),
            })}
          </p>
        )}
        {state === "taken" && (
          <p className="callout-note">
            {t("Taken. {value0} goes to whoever is right.", {
              value0: money(full.payout),
            })}
          </p>
        )}
        {state === "withdrawn" && (
          <p className="callout-note">
            {t("The caller took this callout back.")}
          </p>
        )}
        {state === "closed" && (
          <p className="callout-note">
            {t("Trading has closed. The result comes after the review period.")}
          </p>
        )}
        {state === "resolved" && winner && (
          <div className="callout-result" data-outcome={winner}>
            <strong>
              {winner === "invalid"
                ? t("Result: invalid. Everyone is refunded.")
                : winner === terms.callerOutcome
                  ? t("Result: {value0}. The caller was right.", {
                      value0: side(winner),
                    })
                  : t("Result: {value0}. The caller was wrong.", {
                      value0: side(winner),
                    })}
            </strong>
            <PredictionResolutionSummary market={m.market} />
          </div>
        )}
        {state !== "resolved" && m.market.proposal && (
          <PredictionResolutionSummary market={m.market} />
        )}

        <p className="callout-meta">
          {t("Trading closes {value0}", {
            value0: predictionCloseLabel(m.market.closeTs, locale),
          })}{" "}
          ·{" "}
          <Link href={`/predictions/${m.key.toBase58()}`}>
            {t("Market and rules")}
          </Link>
        </p>

        {(state === "open" || state === "partly") &&
          (!chain ? (
            <button
              type="button"
              className="ui-btn ui-btn-primary callout-action"
              onClick={() => openPicker("solana")}
            >
              {t("Connect wallet to take it")}
            </button>
          ) : mine ? (
            <>
              <CalloutShare
                path={calloutPath(m.key, order.orderId)}
                text={shareText}
              />
              <button
                type="button"
                className="ui-btn callout-action"
                disabled={pending}
                onClick={() => void act("withdraw")}
              >
                {pending ? t("Confirm in wallet…") : t("Take it back")}
              </button>
            </>
          ) : wallet ? (
            <button
              type="button"
              className="ui-btn ui-btn-primary callout-action"
              disabled={pending}
              onClick={() => void act("take")}
            >
              {pending
                ? t("Confirm in wallet…")
                : t("Take {value0} for {value1}", {
                    value0: side(terms.takerOutcome),
                    value1: money(terms.takerCost.add(terms.takerFee)),
                  })}
            </button>
          ) : null)}
        {!!walletShort && (
          <div className="callout-funds" role="status">
            <p>
              {t("Your wallet needs {value0} more to take this.", {
                value0: money(walletShort),
              })}
            </p>
            <TestUsdcFaucet
              mint={m.market.collateralMint}
              note="Valueless devnet test collateral. Claim, then try again."
              onClaimed={() => setWalletShort(null)}
            />
          </div>
        )}
        {(state === "open" || state === "partly") && !mine && (
          <p className="callout-fine">
            {t(
              "Includes the {value0} taker fee. The order is public: if someone takes it first, it closes.",
              { value0: money(terms.takerFee) },
            )}
          </p>
        )}
        {issue && <p role="alert">{t(issue)}</p>}
      </section>
      <TransactionToast signature={signature} />
    </CalloutShell>
  );
}
