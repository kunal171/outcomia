"use client";
import { sweepBookInstructions } from "../lib/fee-sweep";
import { useIndexerUpdates } from "./use-indexer-updates";
import { useI18n } from "./preferences-provider";

/** Public shared order book and signed owner actions. Old queues are separate recovery paths. */
import Link from "next/link";
import { useEffect, useMemo, useState, useRef, type ReactNode } from "react";
import { AnchorProvider, BN } from "@anchor-lang/core";
import { useAnchorWallet, useConnection } from "@solana/wallet-adapter-react";
import {
  PublicKey,
  SystemProgram,
  Transaction,
  type TransactionInstruction,
} from "@solana/web3.js";
import {
  depositShortfall,
  FUNDING_ERRORS,
  maxBuyCost,
} from "../lib/order-funding";
import {
  explainError,
  FriendlyError,
  programErrorName,
} from "../lib/transactions/errors";
import { failEarly, showFailure } from "../lib/transactions/status";
import { explainSelfTrade } from "./self-trade";
import { bookChance } from "../lib/prediction-series";
import { simulationFailure } from "../lib/transactions/provider";
import {
  readSharedBook,
  assertSharedTransactionFits,
  buildSharedTrade,
  cancelShared,
  closeFinishedShared,
  sharedBookPda,
  sharedAccounts,
  SHARED_BALANCES_ENABLED,
  variant,
  assetCustody,
  assetAuthorityPda,
  assetVaultPda,
  departedOrder,
  bestBuyPrice,
  bestSellPrice,
  type ClubTrading,
  type Outcome,
  type Side,
  type SharedSnapshot,
} from "../lib/shared";
import { initializeClubPositionInstruction } from "../lib/clubs";
import {
  getOutcomiaProgram,
  getOutcomiaReadProgram,
  deriveAdminRecordPda,
  deriveProtocolConfigPda,
  parseTokenAmount,
  formatAtomicAmount,
  TOKEN_PROGRAM_ID,
  transactionExplorerUrl,
  getOutcomiaAccounts,
} from "../lib/outcomia";
import { derivePredictionPositionPda, type PredictionMarketAccount } from "../lib/prediction";
import {
  createAssociatedTokenAccountIdempotentInstruction,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import { readableAmount, inversePrice } from "../lib/market-display";
import { SharedAssetFunds } from "./shared-wallet";
import { SpotTradeWorkspace } from "./spot-trade-workspace";
import { PredictionTradeWorkspace } from "./prediction/trade-workspace";
import { SharedOpenOrders } from "./shared-open-orders";
import { useProtocolRole } from "./protocol-role-provider";
import { isMobileMint } from "../lib/collateral-display";
import { prepareMobileOrderSession, readMobileTrading, relayMobileOrder } from "../lib/smart-wallet/trading";
import { buildMobileBinaryOrder, planMobileTradeFunding } from "../lib/smart-wallet/binary";
import { useMobileTrading } from "./prediction/use-mobile-trading";
import { MobileTradingControls, MobileTradingRecovery } from "./prediction/mobile-trading-controls";
import { MobilePositionSummary } from "./prediction/mobile-position-summary";
interface Props {
  /** Spot keeps its existing combined view; predictions split trading from order management. */
  view?: "all" | "trade" | "orders";
  refreshKey?: number;
  browserPosition?: ReactNode;
  binaryMarket?: PredictionMarketAccount;
  market: PublicKey;
  onChanged?: () => void;
  tradingOpen: boolean;
  /** Data refresh can pause new orders without changing the displayed lifecycle. */
  entryDisabled?: boolean;
  kind: "spot" | "prediction";
  authority: PublicKey;
  quoteMint: PublicKey;
  quoteDecimals: number;
  quoteSymbol: string;
  baseMint?: PublicKey;
  baseDecimals?: number;
  baseSymbol?: string;
  /** Club markets trade on their club book under the program's membership rules. */
  club?: ClubTrading;
  /** Receives YES's chance from the order book (null when there is none or
   * trading is closed), which the chart shows until the first trade. */
  onBookChance?: (chance: number | null) => void;
}
export function SharedMarket(props: Props) {
  const { connection } = useConnection(),
    wallet = useAnchorWallet();
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  if (!SHARED_BALANCES_ENABLED) return props.browserPosition ?? null;
  if (!mounted) return null;
  return (
    <Market
      key={`${connection.rpcEndpoint}:${wallet?.publicKey ?? "reader"}:${props.market}`}
      {...props}
    />
  );
}
function Market(props: Props) {
  const { t } = useI18n();

  const wallet = useAnchorWallet(),
    { connection } = useConnection(),
    role = useProtocolRole();
  const program = useMemo(
    () => getOutcomiaReadProgram(connection),
    [connection],
  );
  const [snapshot, setSnapshot] = useState<SharedSnapshot | null>(null),
    [loaded, setLoaded] = useState(false),
    [issue, setIssue] = useState<string | null>(null),
    [pending, setPending] = useState(false),
    [revision, setRevision] = useState(0),
    [signature, setSignature] = useState<string | null>(null),
    [notice, setNotice] = useState("");
  const [side, setSide] = useState<Side>("bid"),
    [outcome, setOutcome] = useState<Outcome>(
      props.kind === "spot" ? "spot" : "yes",
    ),
    [price, setPrice] = useState(""),
    [quantity, setQuantity] = useState("");
  const [fundingOpen, setFundingOpen] = useState(false);
  const mobile = useMobileTrading(connection,
    props.kind === "prediction" && !props.club && isMobileMint(props.quoteMint.toBase58()));
  const [preferMobile, setPreferMobile] = useState(false);
  const [claiming, setClaiming] = useState(false);
  const mobileAvailable = !!mobile.wallet && !mobile.wallet.hybrid && (
    mobile.wallet.sponsorEnabled || (props.view === "orders" && !!mobile.wallet.collateralSponsorEnabled)
  );
  // Never silently switch a mobile order draft to an extension during recovery.
  const wantsMobile = !!mobile.profile && (!wallet || preferMobile);
  const mobileSelected = mobileAvailable && wantsMobile;
  const owner = wantsMobile
    ? mobileSelected && mobile.wallet
      ? new PublicKey(mobile.wallet.authority)
      : undefined
    : wallet?.publicKey;
  const [fundingReview, setFundingReview] = useState<{ key: string; atoms: string }>();
  const sendingMobileOrder = useRef(false);
  const orderKey = JSON.stringify([props.market.toBase58(), props.quoteMint.toBase58(), owner?.toBase58(), outcome, side, price, quantity]);
  const reviewedFunding = mobileSelected && fundingReview?.key === orderKey ? fundingReview : undefined;
  // Live updates (and the parent's refreshKey) reload in the background:
  // only a first load or a different market shows the loading state.
  const shown = useRef("");
  useIndexerUpdates(() => setRevision((v) => v + 1), [props.market.toBase58()]);
  const chance =
    snapshot && props.kind === "prediction" && props.tradingOpen
      ? (() => {
          const payout = Number(snapshot.book.payoutPerContract.toString());
          const at = (v: BN | null) =>
            v ? Number(v.toString()) / payout : null;
          return bookChance(
            at(bestBuyPrice(snapshot.book, "yes")),
            at(bestSellPrice(snapshot.book, "yes")),
          );
        })()
      : null;
  const reportChance = props.onBookChance;
  useEffect(() => reportChance?.(chance), [reportChance, chance]);
  useEffect(() => () => reportChance?.(null), [reportChance]);
  useEffect(() => {
    let dead = false;
    const identity = `${props.market.toBase58()}:${props.club?.club.toBase58() ?? ""}`;
    if (shown.current !== identity) setLoaded(false);
    void readSharedBook(program, props.market, props.club)
      .then((s) => {
        if (!dead) {
          shown.current = identity;
          setSnapshot(s);
          setLoaded(true);
          setIssue(null);
        }
      })
      .catch((e) => {
        if (!dead) setIssue(String(e));
      });
    return () => {
      dead = true;
    };
  }, [program, props.market, props.club, revision, props.refreshKey]);
  async function transact(
    action: "initialize" | "trade" | "cancel" | "fees",
    order?: PublicKey,
  ) {
    if (!wallet) return;
    setPending(true);
    setIssue(null);
    setSignature(null);
    setNotice("");
    try {
      const p = getOutcomiaProgram(connection, wallet),
        tx = new Transaction();
      if (action === "initialize")
        tx.add(
          await p.methods
            .initializeSharedBook(variant(props.kind))
            .accountsPartial({
              authority: wallet.publicKey,
              adminRecord: deriveAdminRecordPda(wallet.publicKey),
              market: props.market,
              book: sharedBookPda(props.market),
              systemProgram: SystemProgram.programId,
            })
            .instruction(),
        );
      else {
        const current = await readSharedBook(p, props.market, props.club);
        if (!current) throw new Error("Shared book is not initialized");
        if (action === "fees") {
          // The whole balance goes to the protocol treasury.
          tx.add(
            ...(await sweepBookInstructions(
              p,
              wallet.publicKey,
              current.key,
              props.quoteMint,
            )),
          );
        } else if (action === "cancel")
          tx.add(
            await cancelShared(
              p,
              current,
              wallet.publicKey,
              order!,
              props.club,
            ),
            await closeFinishedShared(p, current, order!),
          );
        else {
          // Initialize each mint ledger once; it is reused across every subsequent market.
          const mints =
            props.kind === "spot"
              ? [props.baseMint!, props.quoteMint]
              : [props.quoteMint];
          for (const mint of mints) {
            const c = assetCustody(wallet.publicKey, mint);
            if (
              !(await sharedAccounts(p).assetBalance.fetchNullable(
                c.assetBalance,
              ))
            )
              tx.add(
                await p.methods
                  .initializeAssetBalance()
                  .accountsPartial({
                    ...c,
                    tokenProgram: TOKEN_PROGRAM_ID,
                    systemProgram: SystemProgram.programId,
                  })
                  .instruction(),
              );
          }
          if (props.kind === "prediction") {
            const position = derivePredictionPositionPda(
              props.market,
              wallet.publicKey,
            );
            if (
              !(await getOutcomiaAccounts(p).predictionPosition.fetchNullable(
                position,
              ))
            )
              tx.add(
                props.club
                  ? await initializeClubPositionInstruction(
                      p,
                      wallet.publicKey,
                      props.market,
                      position,
                    )
                  : await p.methods
                      .initializePredictionPosition()
                      .accountsPartial({
                        owner: wallet.publicKey,
                        market: props.market,
                        position,
                        systemProgram: SystemProgram.programId,
                      })
                      .instruction(),
              );
          }
          const limit = parseTokenAmount(price, props.quoteDecimals, "Price");
          const amount = parseTokenAmount(
            quantity,
            props.kind === "prediction" ? 0 : props.baseDecimals!,
            "Quantity",
          );
          const setup = [...tx.instructions];
          const planWith = (prefix: TransactionInstruction[]) =>
            buildSharedTrade(
              p,
              current,
              wallet.publicKey,
              outcome,
              side,
              limit,
              amount,
              prefix,
              undefined,
              props.club,
            );
          let plan = await planWith(setup).catch((e: unknown) => {
            throw explainSelfTrade(e, t, props.quoteDecimals);
          });
          tx.add(...plan.instructions);
          // Short of free collateral: deposit the gap from the wallet in this
          // same transaction instead of failing.
          if (props.kind === "prediction") {
            const failure = await simulationFailure(
              connection,
              wallet.publicKey,
              tx,
            );
            if (
              failure &&
              side === "ask" &&
              FUNDING_ERRORS.has(programErrorName(failure) ?? "")
            ) {
              // A sell locks contracts you hold; collateral can't cover it.
              // `undefined` when the read fails: then the count is unknown,
              // not zero.
              const held = await getOutcomiaAccounts(p)
                .predictionPosition.fetchNullable(
                  derivePredictionPositionPda(props.market, wallet.publicKey),
                )
                .catch(() => undefined);
              throw failEarly({
                message:
                  held === undefined
                    ? t(
                        "You don't hold enough contracts of this outcome to sell that many.",
                      )
                    : t(
                        "You hold {value0} {value1} contracts. Sell fewer, or buy {value2} to bet against {value1}.",
                        {
                          value0: (outcome === "yes"
                            ? (held?.yesFree ?? 0)
                            : (held?.noFree ?? 0)
                          ).toString(),
                          value1: outcome.toUpperCase(),
                          value2: outcome === "yes" ? "NO" : "YES",
                        },
                      ),
                code: programErrorName(failure) ?? undefined,
                detail: failure.logs.join("\n"),
              });
            }
            if (
              failure &&
              FUNDING_ERRORS.has(programErrorName(failure) ?? "")
            ) {
              const config = await getOutcomiaAccounts(p)
                .protocolConfig.fetchNullable(deriveProtocolConfigPda())
                .catch(() => null);
              const needed = maxBuyCost({
                price: limit,
                quantity: amount,
                feeBps: config?.takerFeeBps ?? 1000,
              });
              const top = await depositShortfall(
                p,
                wallet.publicKey,
                props.quoteMint,
                needed,
              );
              if (!top.instruction)
                throw failEarly({
                  // A zero gap means the free balance covers this order, so
                  // the wallet is not the problem.
                  message: top.walletShort.isZero()
                    ? t(
                        "Your free balance of {value0} {value1} covers this order, but the program rejected it ({value2}). Refresh and try again.",
                        {
                          value0: readableAmount(top.free, props.quoteDecimals),
                          value1: props.quoteSymbol,
                          value2: programErrorName(failure) ?? "",
                        },
                      )
                    : t(
                        "Not enough {value0}: add {value1} more to your wallet for this order.",
                        {
                          value0: props.quoteSymbol,
                          value1: readableAmount(
                            top.walletShort,
                            props.quoteDecimals,
                          ),
                        },
                      ),
                  code: programErrorName(failure) ?? undefined,
                  detail: failure.logs.join("\n"),
                });
              plan = await planWith([...setup, top.instruction]);
              tx.instructions = [
                ...setup,
                top.instruction,
                ...plan.instructions,
              ];
              setNotice(
                t("Includes a deposit of {value0} {value1} from your wallet.", {
                  value0: readableAmount(top.deposit, props.quoteDecimals),
                  value1: props.quoteSymbol,
                }),
              );
            }
          }
          if (plan.remaining.gtn(0))
            setNotice(
              t("{value0} was not posted: {value1}.", {
                value0: readableAmount(
                  plan.remaining,
                  props.kind === "prediction" ? 0 : props.baseDecimals!,
                ),
                value1:
                  plan.stopReason === "zero-notional"
                    ? t("its value is below one quote atom")
                    : plan.stopReason === "packet-limit"
                      ? t(
                          "the transaction size limit was reached; submit again to continue",
                        )
                      : t(
                          "the three-maker limit was reached; refresh before retrying",
                        ),
              }),
            );
        }
      }
      assertSharedTransactionFits(tx, wallet.publicKey);
      const confirmed = await (p.provider as AnchorProvider).sendAndConfirm(tx);
      setSignature(confirmed);
      setRevision((v) => v + 1);
      props.onChanged?.();
      if (action === "trade") {
        setPrice("");
        setQuantity("");
      }
    } catch (e) {
      // Failures before the wallet opens are not in the transaction panel.
      if (!(e instanceof FriendlyError)) showFailure(explainError(e));
      setIssue(e instanceof Error ? e.message : String(e));
      setNotice("");
    } finally {
      setPending(false);
    }
  }
  async function transactMobile(order?: PublicKey, approvedAtoms?: string) {
    if (!mobile.profile || !owner || sendingMobileOrder.current || pending ||
      claiming || mobile.busy || (!order && (!props.tradingOpen || props.entryDisabled))) return;
    sendingMobileOrder.current = true;
    setPending(true);
    setIssue(null);
    setSignature(null);
    setNotice("");
    try {
      const [verified, current] = await Promise.all([
        readMobileTrading(), readSharedBook(program, props.market),
      ]);
      if (!current) throw new Error("Shared book is not initialized");
      if (!current.book.quoteMint.equals(props.quoteMint)) throw new Error("Market collateral changed");
      if (verified.authority !== owner.toBase58()) throw new Error("The mobile wallet changed");
      const request = order ? undefined : {
        outcome: outcome === "no" ? "no" as const : "yes" as const,
        side,
        price: parseTokenAmount(price, props.quoteDecimals, "Price"),
        quantity: parseTokenAmount(quantity, 0, "Quantity"),
      };
      const funding = request
        ? await planMobileTradeFunding(program, verified, current, request)
        : undefined;
      if (funding && funding.amountAtoms !== approvedAtoms) {
        setFundingReview({ key: orderKey, atoms: funding.amountAtoms });
        return;
      }
      setFundingReview(undefined);
      const session = await prepareMobileOrderSession(connection, mobile.profile, verified, funding);
      // Session approval can take time. Refresh FIFO heads before signing the order.
      const live = await readSharedBook(program, props.market);
      if (!live) throw new Error("Shared book is unavailable");
      if (!live.book.quoteMint.equals(props.quoteMint)) throw new Error("Market collateral changed");
      let instructions: TransactionInstruction[];
      if (order) {
        instructions = [await cancelShared(program, live, owner, order)];
      } else {
        const plan = await buildMobileBinaryOrder(
          connection, program, session.wallet, session.signer, live, request!,
        ).catch((cause: unknown) => {
          throw explainSelfTrade(cause, t, props.quoteDecimals);
        });
        if (plan.instructions.length === 0)
          throw new Error("No part of this order fits the current book and transaction limits.");
        instructions = plan.instructions;
        if (plan.remaining.gtn(0)) {
          setNotice(t(
            "{value0} contracts were not posted. Refresh the book before continuing.",
            { value0: plan.remaining.toString() },
          ));
        }
      }
      setSignature(await relayMobileOrder(connection, session.wallet, session.signer, props.market, instructions));
      setRevision((value) => value + 1);
      props.onChanged?.();
      if (!order) {
        setPrice("");
        setQuantity("");
      }
    } catch (cause) {
      setIssue(cause instanceof Error ? cause.message : String(cause));
      setNotice("");
    } finally {
      sendingMobileOrder.current = false;
      setPending(false);
    }
  }

  const walletChoice = wallet && (mobileAvailable || wantsMobile) && (
    <label className="prediction-funding">
      {t("Trading wallet")}
      <select value={wantsMobile ? "mobile" : "browser"} disabled={pending || claiming || mobile.busy}
        onChange={(event) => setPreferMobile(event.target.value === "mobile")}>
        <option value="browser">{t("Browser wallet")}</option>
        <option value="mobile">{t("Mobile wallet")}</option>
      </select>
    </label>
  );
  const mobileControls = mobileSelected && mobile.wallet?.sponsorEnabled
    && <MobileTradingControls
      mint={props.quoteMint.toBase58()}
      trading={mobile}
      pending={pending || claiming}
      showSessionNotice={props.view === "trade" && props.tradingOpen}
    />;

  // Club books are created with their market; there is nothing to set up here.
  const canSetup =
    !props.club &&
    !!wallet?.publicKey.equals(props.authority) &&
    !role.loading &&
    !role.error &&
    (role.role === "admin" || role.role === "super-admin");
  const departed = (snapshot?.orders ?? []).filter(
    (r) => "open" in r.account.status && departedOrder(props.club, r.account),
  );
  const feedback = (
    <div className="prediction-feedback">
      {issue && <p role="alert">{t(issue ?? "")}</p>}
      {notice && signature && <p role="status">{t(notice ?? "")}</p>}
      {signature && (
        <a
          href={transactionExplorerUrl(signature)}
          target="_blank"
          rel="noreferrer"
        >
          {t("View transaction ↗")}
        </a>
      )}
    </div>
  );
  const openOrders = (
    <SharedOpenOrders
      snapshot={snapshot}
      loaded={loaded}
      owner={owner}
      pending={pending || claiming || (mobileSelected && (mobile.busy || mobile.wallet?.pending || !mobile.wallet?.sponsorEnabled))}
      decimals={props.quoteDecimals}
      quantityDecimals={props.kind === "prediction" ? 0 : props.baseDecimals!}
      symbol={props.quoteSymbol}
      assetSymbol={props.baseSymbol}
      onCancel={(order) => void (mobileSelected ? transactMobile(order) : transact("cancel", order))}
    />
  );
  // Any admin may sweep: the program only pays the protocol treasury.
  const fees =
    snapshot && (role.role === "super-admin" || role.role === "admin") ? (
      <details className="prediction-fees">
        <summary>{t("Protocol fees")}</summary>
        <p>
          {t("{value0} earned. Sweeping sends it to the protocol treasury.", {
            value0: `${readableAmount(snapshot.book.accruedQuoteFees, props.quoteDecimals)} ${props.quoteSymbol}`,
          })}
        </p>
        <button
          type="button"
          disabled={pending || snapshot.book.accruedQuoteFees.isZero()}
          onClick={() => void transact("fees")}
        >
          {t("Sweep fees to treasury")}
        </button>
      </details>
    ) : null;

  // Each view owns its markup; all signing and refreshed queue reads stay above.
  if (props.view === "orders")
    return (
      <section className="shared-market shared-orders-view">
        <div className="shared-orders-toolbar">
          <button
            type="button"
            disabled={pending}
            onClick={() => setRevision((v) => v + 1)}
          >
            {t("Refresh orders")}
          </button>
        </div>
        {walletChoice}
        {mobileControls}
        {mobileSelected && mobile.wallet ? (
          <MobilePositionSummary
            key={mobile.wallet.authority}
            market={props.market.toBase58()}
            wallet={mobile.wallet}
            terms={props.binaryMarket}
            decimals={props.quoteDecimals}
            symbol={props.quoteSymbol}
            refresh={revision + (props.refreshKey ?? 0)}
            busy={pending || mobile.busy}
            onWorking={setClaiming}
            onClaimed={() => {
              setRevision((value) => value + 1);
              props.onChanged?.();
            }}
          />
        ) : props.browserPosition}
        {openOrders}
        {departed.length > 0 && wallet && (
          <div className="access-card">
            <p>
              {t(
                "{value0} open orders belong to former members. They cannot fill and block their queues until cleared; funds return to their owners.",
                { value0: String(departed.length) },
              )}
            </p>
            <button
              type="button"
              className="admin-action-button"
              disabled={pending}
              onClick={() => void transact("cancel", departed[0].publicKey)}
            >
              {t("Clear one departed order")}
            </button>
          </div>
        )}
        {feedback}
        {fees}
      </section>
    );
  if (props.kind === "prediction" && !props.tradingOpen)
    return (
      <div className="prediction-closed-feedback">
        {pending && (
          <p role="status">{t("Waiting for transaction confirmation…")}</p>
        )}
        {feedback}
      </div>
    );
  const callout = !props.club && props.tradingOpen && (
    <p className="callout-entry">
      <Link href={`/c/new?market=${props.market.toBase58()}`}>
        {t("Call a friend on this market →")}
      </Link>
    </p>
  );
  if (props.kind === "prediction")
    return (
      <>
        {callout}
        {walletChoice}
        {mobileControls}
        <PredictionTradeWorkspace
          snapshot={snapshot}
          loaded={loaded}
          failed={!!issue}
          pending={pending}
          disabled={!!props.entryDisabled || !props.tradingOpen || (mobileSelected && (mobile.busy || !!mobile.wallet?.pending))}
          connected={!!owner}
          connectionPrompt={(wantsMobile || (!wallet && mobile.passkeyLogin)) ? (
            <MobileTradingRecovery trading={mobile} />
          ) : undefined}
          owner={owner}
          pendingLabel={mobileSelected ? "Submitting from mobile wallet…" : undefined}
          symbol={props.quoteSymbol}
          decimals={props.quoteDecimals}
          outcome={outcome === "no" ? "no" : "yes"}
          side={side}
          price={price}
          quantity={quantity}
          onOutcome={setOutcome}
          onSide={setSide}
          onPrice={setPrice}
          onQuantity={setQuantity}
          onSubmit={() =>
            void (mobileSelected
              ? transactMobile(undefined, reviewedFunding?.atoms)
              : transact("trade"))
          }
          submitLabel={reviewedFunding ? "Approve and trade" : undefined}
          review={reviewedFunding && (
            <div className="prediction-funding">
              <p role="status">{t("Move {value0} {value1} into your trading balance, approve up to 10 minutes of trading, and submit this order.", {
                value0: formatAtomicAmount(new BN(reviewedFunding.atoms), props.quoteDecimals),
                value1: props.quoteSymbol,
              })}</p>
              <button type="button" className="text-button" disabled={pending}
                onClick={() => setFundingReview(undefined)}>
                {t("Cancel")}
              </button>
            </div>
          )}
          onInitialize={
            canSetup && props.tradingOpen
              ? () => void transact("initialize")
              : undefined
          }
          feedback={feedback}
          funding={!mobileSelected && (
            <details
              className="prediction-funding"
              onToggle={(event) =>
                event.currentTarget.open && setFundingOpen(true)
              }
            >
              <summary>
                {t("Funds · {value0}", { value0: props.quoteSymbol })}
              </summary>
              {fundingOpen && (
                <SharedAssetFunds
                  key={`quote:${revision}`}
                  mint={props.quoteMint}
                  decimals={props.quoteDecimals}
                  symbol={props.quoteSymbol}
                  onChanged={() => setRevision((v) => v + 1)}
                />
              )}
            </details>
          )}
        />
      </>
    );

  const bid = snapshot?.book.bestPrices[0],
    ask = snapshot?.book.bestPrices[1];
  const quote = bid && ask ? bid.add(ask).divn(2) : (bid ?? ask);
  return (
    <section className="shared-market spot-market">
      <div className="section-heading">
        <h2>{t("Trade this pair")}</h2>
        <button
          type="button"
          disabled={pending}
          onClick={() => setRevision((v) => v + 1)}
        >
          {t("Refresh")}
        </button>
      </div>
      {!props.tradingOpen && (
        <p role="status">
          {t(
            "Trading is closed. You can still cancel orders and withdraw free funds.",
          )}
        </p>
      )}
      {!loaded && !issue && <p>{t("Loading shared book…")}</p>}
      {loaded && !snapshot && (
        <p>
          {canSetup && props.tradingOpen ? (
            <button
              type="button"
              disabled={pending}
              onClick={() => void transact("initialize")}
            >
              {t("Enable shared-wallet book")}
            </button>
          ) : (
            t("The market creator has not enabled the shared book.")
          )}
        </p>
      )}
      {loaded && quote && (
        <div className="market-rate-card">
          <div>
            <h3>
              {`1 ${props.baseSymbol} ≈ ${readableAmount(quote, props.quoteDecimals)}  ${props.quoteSymbol}`}
            </h3>
            <p>
              {`1 ${props.quoteSymbol} ≈ ${inversePrice(quote, props.quoteDecimals)} ${props.baseSymbol}`}
            </p>
            <p>
              {t(
                "Indicative shared-book quote {value0}; execution prices and fees can differ.",
                { value0: bid && ask ? t("(midpoint)") : t("(one side only)") },
              )}
            </p>
          </div>
        </div>
      )}
      {snapshot && (
        <>
          <SpotTradeWorkspace
            snapshot={snapshot}
            loaded={loaded}
            failed={!!issue}
            pending={pending}
            connected={!!wallet}
            canTrade={props.tradingOpen && !props.entryDisabled}
            baseSymbol={props.baseSymbol!}
            quoteSymbol={props.quoteSymbol}
            baseDecimals={props.baseDecimals!}
            quoteDecimals={props.quoteDecimals}
            side={side}
            price={price}
            quantity={quantity}
            onSide={setSide}
            onPrice={setPrice}
            onQuantity={setQuantity}
            onTrade={() => void transact("trade")}
          />
          {wallet && openOrders}
        </>
      )}
      {feedback}
      {fees}
      <details
        className="spot-funding"
        onToggle={(event) => {
          if (event.currentTarget.open) setFundingOpen(true);
        }}
      >
        <summary>{t("Deposit & withdraw")}</summary>
        {fundingOpen && (
          <div className="spot-funding-assets">
            <SharedAssetFunds
              key={`quote:${revision}`}
              mint={props.quoteMint}
              decimals={props.quoteDecimals}
              symbol={props.quoteSymbol}
              onChanged={() => setRevision((v) => v + 1)}
            />
            {props.baseMint && (
              <SharedAssetFunds
                key={`base:${revision}`}
                mint={props.baseMint}
                decimals={props.baseDecimals!}
                symbol={props.baseSymbol!}
                onChanged={() => setRevision((v) => v + 1)}
              />
            )}
          </div>
        )}
      </details>
    </section>
  );
}
