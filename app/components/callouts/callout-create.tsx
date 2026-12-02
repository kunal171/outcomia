"use client";
/** Post a callout: pick a side and price, and share the link. The order rests
 * on the market's public book until someone takes it or the caller cancels. */
import Link from "next/link";
import { useMemo, useState } from "react";
import { BN, type AnchorProvider } from "@anchor-lang/core";
import { useAnchorWallet, useConnection } from "@solana/wallet-adapter-react";
import { Transaction } from "@solana/web3.js";
import {
  CalloutCrossesError,
  calloutPath,
  fundingInstructions,
  planCallout,
  type CalloutOutcome,
} from "../../lib/callouts";
import { FIXTURES, fixtureFor } from "../../lib/gameday-fixtures";
import { readableAmount } from "../../lib/market-display";
import { getOutcomiaProgram } from "../../lib/outcomia";
import { predictionCloseLabel } from "../../lib/prediction-display";
import { assertSharedTransactionFits, readSharedBook } from "../../lib/shared";
import { useNetworkWallet } from "../network-wallet-provider";
import { useI18n } from "../preferences-provider";
import { TestUsdcFaucet } from "../test-usdc-faucet";
import { CalloutShell } from "./callout-view";
import { CalloutShare } from "./share";
import { useCalloutMarket } from "./use-callout-market";

export function CalloutCreate({ market }: { market: string | null }) {
  const { t } = useI18n();
  if (!market)
    return (
      <CalloutShell>
        <section className="ui-card callout-card">
          <p className="ui-eyebrow">{t("Callout")}</p>
          <h1 className="callout-question">{t("Pick a match to call")}</h1>
          <ul className="callout-fixtures">
            {FIXTURES.flatMap((f) =>
              f.markets.map((m) => (
                <li key={m.address}>
                  <Link href={`/c/new?market=${m.address}`}>
                    <strong>{`${f.home} v ${f.away}`}</strong>
                    <span>{t(m.label)}</span>
                  </Link>
                </li>
              )),
            )}
          </ul>
        </section>
      </CalloutShell>
    );
  return <Form market={market} />;
}

function Form({ market }: { market: string }) {
  const { t, locale } = useI18n();
  const { data: m, error } = useCalloutMarket(market);
  const wallet = useAnchorWallet(),
    { connection } = useConnection(),
    { chain, openPicker } = useNetworkWallet();
  const [outcome, setOutcome] = useState<CalloutOutcome>("yes"),
    [price, setPrice] = useState("60"),
    [contracts, setContracts] = useState("10"),
    [pending, setPending] = useState(false),
    [issue, setIssue] = useState<string | null>(null),
    [walletShort, setWalletShort] = useState<BN | null>(null),
    [crosses, setCrosses] = useState<CalloutCrossesError | null>(null),
    [posted, setPosted] = useState<string | null>(null);
  const fixture = fixtureFor(market);

  // Whole cents from 1 to 99, and whole contracts up to 10,000.
  const parsed = useMemo(() => {
    if (!m) return null;
    const c = Number(price),
      n = Number(contracts);
    if (!Number.isInteger(c) || c < 1 || c > 99) return null;
    if (!Number.isInteger(n) || n < 1 || n > 10_000) return null;
    const atoms = m.market.payoutPerContract.muln(c).divn(100);
    if (!atoms.mod(m.market.priceTick).isZero()) return null;
    return { atoms, count: new BN(n) };
  }, [m, price, contracts]);

  if (error)
    return (
      <CalloutShell>
        <section className="ui-card callout-card">
          <p role="alert">{t(error)}</p>
        </section>
      </CalloutShell>
    );
  if (!m)
    return (
      <CalloutShell>
        <p role="status">{t("Loading market…")}</p>
      </CalloutShell>
    );
  const symbol = m.metadata?.quoteSymbol ?? "collateral";
  const money = (atoms: BN) => `${readableAmount(atoms, m.decimals)} ${symbol}`;
  const question = m.metadata?.displayName ?? t("Prediction market");
  const side = (o: CalloutOutcome) => t(o.toUpperCase());
  const open =
    "open" in m.market.status &&
    m.market.closeTs.gtn(Math.floor(Date.now() / 1000));
  const payout = m.market.payoutPerContract;

  async function post() {
    if (!wallet || !m || !parsed) return;
    setPending(true);
    setIssue(null);
    setWalletShort(null);
    setCrosses(null);
    try {
      const program = getOutcomiaProgram(connection, wallet);
      const snapshot = await readSharedBook(program, m.key);
      if (!snapshot) throw new Error("This market has no order book.");
      const funding = await fundingInstructions(
        program,
        wallet.publicKey,
        m.key,
        m.market.collateralMint,
        parsed.atoms.mul(parsed.count),
      );
      if (funding.walletShort.gtn(0)) {
        setWalletShort(funding.walletShort);
        return;
      }
      const { instruction, orderId } = await planCallout(
        program,
        snapshot,
        wallet.publicKey,
        outcome,
        parsed.atoms,
        parsed.count,
        funding.instructions,
      );
      const tx = new Transaction().add(...funding.instructions, instruction);
      assertSharedTransactionFits(tx, wallet.publicKey);
      await (program.provider as AnchorProvider).sendAndConfirm(tx);
      setPosted(calloutPath(m.key, orderId));
    } catch (cause) {
      if (cause instanceof CalloutCrossesError) setCrosses(cause);
      else setIssue(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setPending(false);
    }
  }
  const cents = (atoms: BN) => atoms.muln(100).div(payout).toNumber();

  if (posted)
    return (
      <CalloutShell>
        <section className="ui-card callout-card">
          <p className="ui-eyebrow">{t("Callout posted")}</p>
          <h1 className="callout-question">{question}</h1>
          <p className="callout-claim">
            {t("You say")}{" "}
            <strong data-outcome={outcome}>{side(outcome)}</strong>{" "}
            {t("at {value0}", { value0: `${price}¢` })}
          </p>
          <p className="callout-note">
            {t("Send the link. The first person to take it is your opponent.")}
          </p>
          <CalloutShare
            path={posted}
            text={t(
              "I say {value0} on “{value1}” at {value2}. Take the other side:",
              { value0: side(outcome), value1: question, value2: `${price}¢` },
            )}
          />
          <Link className="ui-btn callout-action" href={posted}>
            {t("Open my callout")}
          </Link>
        </section>
      </CalloutShell>
    );

  return (
    <CalloutShell>
      <section className="ui-card callout-card">
        <p className="ui-eyebrow">
          {fixture
            ? `${fixture.fixture.competition} · ${fixture.fixture.home} v ${fixture.fixture.away}`
            : t("Callout")}
        </p>
        <h1 className="callout-question">{question}</h1>
        <div className="prediction-choice callout-choice">
          {(["yes", "no"] as const).map((o) => (
            <button
              key={o}
              type="button"
              data-outcome={o}
              aria-pressed={outcome === o}
              onClick={() => setOutcome(o)}
            >
              <span>{t("I say {value0}", { value0: side(o) })}</span>
            </button>
          ))}
        </div>
        <div className="callout-fields">
          <label>
            {t("Your price, in cents")}
            <input
              inputMode="numeric"
              value={price}
              onChange={(e) => {
                setPrice(e.target.value.replace(/\D/g, ""));
                setCrosses(null);
              }}
            />
          </label>
          <label>
            {t("Contracts")}
            <input
              inputMode="numeric"
              value={contracts}
              onChange={(e) => setContracts(e.target.value.replace(/\D/g, ""))}
            />
          </label>
        </div>
        {parsed ? (
          <dl className="callout-terms">
            <div>
              <dt>{t("You put in")}</dt>
              <dd>{money(parsed.atoms.mul(parsed.count))}</dd>
            </div>
            <div>
              <dt>{t("Your friend puts in")}</dt>
              <dd>{money(payout.sub(parsed.atoms).mul(parsed.count))}</dd>
            </div>
            <div>
              <dt>{t("Winner takes")}</dt>
              <dd>{money(payout.mul(parsed.count))}</dd>
            </div>
          </dl>
        ) : (
          <p className="callout-note" role="alert">
            {t(
              "Use a whole number of cents from 1 to 99 and of contracts from 1 to 10,000.",
            )}
          </p>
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
        {!open ? (
          <p className="callout-note">
            {t("Trading on this market has closed.")}
          </p>
        ) : !chain ? (
          <button
            type="button"
            className="ui-btn ui-btn-primary callout-action"
            onClick={() => openPicker("solana")}
          >
            {t("Connect wallet to post")}
          </button>
        ) : (
          <button
            type="button"
            className="ui-btn ui-btn-primary callout-action"
            disabled={!parsed || pending || !wallet}
            onClick={() => void post()}
          >
            {pending ? t("Confirm in wallet…") : t("Post callout")}
          </button>
        )}
        {!!walletShort && (
          <div className="callout-funds" role="status">
            <p>
              {t("Your wallet needs {value0} more to post this.", {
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
        <p className="callout-fine">
          {t(
            "Your order is public on the order book. Anyone can take it, and you can take it back while it is open.",
          )}
        </p>
        {crosses && (
          <div className="callout-funds" role="alert">
            <p>
              {t(
                "Someone already sells {value0} for {value1}¢. A callout at your price would trade with them at once instead of waiting for your friend.",
                { value0: side(outcome), value1: String(cents(crosses.now)) },
              )}
            </p>
            <div className="callout-share-actions">
              <Link
                className="ui-btn ui-btn-primary"
                href={`/predictions/${m.key.toBase58()}`}
              >
                {t("Buy {value0} now at {value1}¢", {
                  value0: side(outcome),
                  value1: String(cents(crosses.now)),
                })}
              </Link>
              {crosses.highest.gtn(0) && (
                <button
                  type="button"
                  className="ui-btn"
                  onClick={() => {
                    setPrice(String(cents(crosses.highest)));
                    setCrosses(null);
                  }}
                >
                  {t("Call at {value0}¢ instead", {
                    value0: String(cents(crosses.highest)),
                  })}
                </button>
              )}
            </div>
          </div>
        )}
        {issue && <p role="alert">{t(issue)}</p>}
      </section>
    </CalloutShell>
  );
}
