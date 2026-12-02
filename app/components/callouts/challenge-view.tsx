"use client";
/** One direct challenge: who made it, the stakes, and an accept button only
 * for the invited wallet or whoever opened the link with its key. */
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { BN, type AnchorProvider } from "@anchor-lang/core";
import { useAnchorWallet, useConnection } from "@solana/wallet-adapter-react";
import { PublicKey, Transaction, type Keypair } from "@solana/web3.js";
import { fundingInstructions, parseOrderId } from "../../lib/callouts";
import {
  acceptChallengeInstruction,
  canAccept,
  cancelChallengeInstruction,
  challengePda,
  challengeTerms,
  closedHow,
  linkKeyFromHash,
  type ChallengeAccount,
} from "../../lib/challenges";
import { readableAmount } from "../../lib/market-display";
import { getOutcomiaProgram } from "../../lib/outcomia";
import { predictionCloseLabel } from "../../lib/prediction-display";
import { assertSharedTransactionFits } from "../../lib/shared";
import { PROGRAM_ID } from "../../lib/solana";
import { useNetworkWallet } from "../network-wallet-provider";
import { PredictionResolutionSummary } from "../prediction/resolution-summary";
import { useI18n } from "../preferences-provider";
import { TestUsdcFaucet } from "../test-usdc-faucet";
import { TransactionToast } from "../transaction-toast";
import { CallerName } from "./caller-name";
import { CalloutShell, cents } from "./callout-view";
import { CalloutShare } from "./share";
import { useCalloutMarket } from "./use-callout-market";

/** Where a creator's own link-key links are remembered, in this browser only. */
export const savedLinkKey = (challenge: PublicKey) =>
  `outcomia:challenge-link:${challenge.toBase58()}`;

type Loaded =
  | { state: "open"; account: ChallengeAccount }
  | { state: "accepted" | "canceled" | "missing" };

export function ChallengeView(props: {
  market: string;
  creator: string;
  id: string;
}) {
  const { t, locale } = useI18n();
  const {
    data: m,
    error: marketError,
    refresh,
    reader,
  } = useCalloutMarket(props.market);
  const wallet = useAnchorWallet(),
    { connection } = useConnection(),
    { chain, openPicker } = useNetworkWallet();
  const id = useMemo(() => parseOrderId(props.id), [props.id]);
  const creator = useMemo(() => {
    try {
      return new PublicKey(props.creator);
    } catch {
      return null;
    }
  }, [props.creator]);
  const [loaded, setLoaded] = useState<Loaded | null>(null),
    [linkKey, setLinkKey] = useState<Keypair | null>(null),
    [savedLink, setSavedLink] = useState<string | null>(null),
    [revision, setRevision] = useState(0),
    [pending, setPending] = useState(false),
    [issue, setIssue] = useState<string | null>(null),
    [signature, setSignature] = useState<string | null>(null),
    [walletShort, setWalletShort] = useState<BN | null>(null);
  useEffect(() => setLinkKey(linkKeyFromHash(window.location.hash)), []);

  const address = useMemo(
    () =>
      m && creator && id ? challengePda(PROGRAM_ID, m.key, creator, id) : null,
    [m, creator, id],
  );

  useEffect(() => {
    if (!address) return;
    try {
      setSavedLink(localStorage.getItem(savedLinkKey(address)));
    } catch {
      setSavedLink(null);
    }
  }, [address]);

  useEffect(() => {
    let dead = false;
    if (!address || !m) return;
    (async (): Promise<Loaded> => {
      // Read the chain directly: the index may not know this account yet.
      const info = await connection.getAccountInfo(address, "confirmed");
      const account =
        info && info.owner.equals(PROGRAM_ID)
          ? (reader.coder.accounts.decode(
              "challenge",
              info.data,
            ) as ChallengeAccount)
          : null;
      if (account) {
        if (!account.market.equals(m.key))
          throw new Error("This link is not a challenge on this market.");
        return { state: "open", account };
      }
      // Accepting or cancelling closes the account; its last transaction says which.
      const [last] = await connection.getSignaturesForAddress(address, {
        limit: 1,
      });
      if (!last) return { state: "missing" };
      const tx = await connection.getTransaction(last.signature, {
        maxSupportedTransactionVersion: 0,
        commitment: "confirmed",
      });
      return { state: closedHow(tx?.meta?.logMessages) ?? "missing" };
    })()
      .then((value) => !dead && setLoaded(value))
      .catch((cause) => {
        if (!dead)
          setIssue(cause instanceof Error ? cause.message : String(cause));
      });
    return () => {
      dead = true;
    };
  }, [address, m, connection, reader, revision]);

  const error =
    (!id || !creator
      ? t("This link has an invalid challenge number.")
      : null) || marketError;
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
  if (!m || !loaded || !creator || !address)
    return (
      <CalloutShell>
        <p role="status">{issue ? t(issue) : t("Loading challenge…")}</p>
      </CalloutShell>
    );

  const symbol = m.metadata?.quoteSymbol ?? "collateral";
  const money = (atoms: BN) => `${readableAmount(atoms, m.decimals)} ${symbol}`;
  const question = m.metadata?.displayName ?? t("Prediction market");
  const side = (o: "yes" | "no") => t(o.toUpperCase());
  const payout = m.market.payoutPerContract;
  const mine = !!wallet?.publicKey.equals(creator);
  const final = m.market.finalOutcome;
  const winner =
    final && ("yes" in final ? "yes" : "no" in final ? "no" : "invalid");

  if (loaded.state !== "open")
    return (
      <CalloutShell>
        <section className="ui-card callout-card">
          <p className="ui-eyebrow">
            {t("Challenge")}{" "}
            <span className="ui-badge">
              {t(
                loaded.state === "accepted"
                  ? "Accepted"
                  : loaded.state === "canceled"
                    ? "Withdrawn"
                    : "Not found",
              )}
            </span>
          </p>
          <h1 className="callout-question">{question}</h1>
          <p className="callout-claim">
            <CallerName wallet={creator.toBase58()} />{" "}
            {t(
              loaded.state === "accepted"
                ? "made this challenge, and it was accepted."
                : loaded.state === "canceled"
                  ? "took this challenge back."
                  : "has no challenge at this link.",
            )}
          </p>
          {winner && (
            <div className="callout-result" data-outcome={winner}>
              <strong>
                {winner === "invalid"
                  ? t("Result: invalid. Everyone is refunded.")
                  : t("Result: {value0}.", { value0: side(winner) })}
              </strong>
            </div>
          )}
          {m.market.proposal && (
            <PredictionResolutionSummary market={m.market} />
          )}
          <Link
            className="ui-btn callout-action"
            href={`/predictions/${m.key.toBase58()}`}
          >
            {t("Market and rules")}
          </Link>
        </section>
      </CalloutShell>
    );

  const c = loaded.account;
  const terms = challengeTerms(c, payout);
  const allowed = canAccept(c, wallet?.publicKey ?? null, linkKey);
  const byLink = !!linkKey?.publicKey.equals(c.invitee);
  const invitedWallet =
    !byLink && !mine && !!wallet?.publicKey.equals(c.invitee);
  const open =
    "open" in m.market.status &&
    m.market.closeTs.gtn(Math.floor(Date.now() / 1000));

  async function act(kind: "accept" | "cancel") {
    if (!wallet || !m || !address || loaded?.state !== "open") return;
    const account = loaded.account;
    setPending(true);
    setIssue(null);
    setSignature(null);
    setWalletShort(null);
    try {
      const program = getOutcomiaProgram(connection, wallet);
      const mint = m.market.collateralMint;
      const tx = new Transaction();
      const signers: Keypair[] = [];
      if (kind === "cancel")
        tx.add(
          await cancelChallengeInstruction(program, {
            signer: wallet.publicKey,
            challenge: address,
            account,
            mint,
          }),
        );
      else {
        const due = challengeTerms(account, m.market.payoutPerContract);
        const funding = await fundingInstructions(
          program,
          wallet.publicKey,
          m.key,
          mint,
          due.acceptorStake,
        );
        if (funding.walletShort.gtn(0)) {
          setWalletShort(funding.walletShort);
          return;
        }
        const invite =
          linkKey && linkKey.publicKey.equals(account.invitee) ? linkKey : null;
        if (invite) signers.push(invite);
        tx.add(
          ...funding.instructions,
          await acceptChallengeInstruction(program, {
            acceptor: wallet.publicKey,
            invite: invite?.publicKey ?? wallet.publicKey,
            challenge: address,
            account,
            mint,
          }),
        );
      }
      assertSharedTransactionFits(tx, wallet.publicKey);
      setSignature(
        await (program.provider as AnchorProvider).sendAndConfirm(tx, signers),
      );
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
      <section className="ui-card callout-card">
        <p className="ui-eyebrow">
          {t("Challenge")} <span className="ui-badge">{t("Private")}</span>
        </p>
        <h1 className="callout-question">{question}</h1>
        <p className="callout-claim">
          {mine ? (
            t("You say")
          ) : (
            <>
              <CallerName wallet={creator.toBase58()} /> {t("says")}
            </>
          )}{" "}
          <strong data-outcome={terms.creatorOutcome}>
            {side(terms.creatorOutcome)}
          </strong>{" "}
          {t("at {value0}", { value0: cents(c.price, payout) })}
        </p>
        <dl className="callout-terms">
          {mine ? (
            <>
              <div>
                <dt>{t("You put in")}</dt>
                <dd>{money(terms.creatorStake)}</dd>
              </div>
              <div>
                <dt>{t("Your friend puts in")}</dt>
                <dd>{money(terms.acceptorStake)}</dd>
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
                <dd data-outcome={terms.acceptorOutcome}>
                  {side(terms.acceptorOutcome)}
                </dd>
              </div>
              <div>
                <dt>{t("You put in")}</dt>
                <dd>{money(terms.acceptorStake)}</dd>
              </div>
              <div>
                <dt>
                  {t("You win if {value0}", {
                    value0: side(terms.acceptorOutcome),
                  })}
                </dt>
                <dd>{money(terms.payout)}</dd>
              </div>
              <div>
                <dt>{t("They put in")}</dt>
                <dd>{money(terms.creatorStake)}</dd>
              </div>
            </>
          )}
        </dl>
        <p className="callout-meta">
          {t("Trading closes {value0}", {
            value0: predictionCloseLabel(m.market.closeTs, locale),
          })}{" "}
          ·{" "}
          <Link href={`/predictions/${m.key.toBase58()}`}>
            {t("Market and rules")}
          </Link>
        </p>
        {!open ? (
          <p className="callout-note">
            {t(
              "Trading has closed, so this challenge can no longer be accepted.",
            )}
          </p>
        ) : !chain ? (
          <button
            type="button"
            className="ui-btn ui-btn-primary callout-action"
            onClick={() => openPicker("solana")}
          >
            {t("Connect wallet to accept")}
          </button>
        ) : mine ? (
          savedLink ? (
            <CalloutShare
              path={savedLink}
              text={t("I challenge you: {value0} on “{value1}”. Accept here:", {
                value0: side(terms.creatorOutcome),
                value1: question,
              })}
            />
          ) : (
            <p className="callout-note">
              {t(
                "Share the link you copied when you made it. This page does not contain its key.",
              )}
            </p>
          )
        ) : allowed ? (
          <button
            type="button"
            className="ui-btn ui-btn-primary callout-action"
            disabled={pending}
            onClick={() => void act("accept")}
          >
            {pending
              ? t("Confirm in wallet…")
              : t("Accept: {value0} for {value1}", {
                  value0: side(terms.acceptorOutcome),
                  value1: money(terms.acceptorStake),
                })}
          </button>
        ) : (
          <p className="callout-note" role="status">
            {t(
              "This challenge is for someone else. Only the invited wallet, or someone with the full link, can accept.",
            )}
          </p>
        )}
        {mine && (
          <button
            type="button"
            className="ui-btn callout-action"
            disabled={pending}
            onClick={() => void act("cancel")}
          >
            {pending ? t("Confirm in wallet…") : t("Take it back")}
          </button>
        )}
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
        {invitedWallet && (
          <p className="callout-fine">
            {t("You were invited by wallet address.")}
          </p>
        )}
        <p className="callout-fine">
          {t(
            "Only you and the other side are in this bet. Nothing goes on the public order book, and there is no fee.",
          )}
        </p>
        {issue && <p role="alert">{t(issue)}</p>}
      </section>
      <TransactionToast signature={signature} />
    </CalloutShell>
  );
}
