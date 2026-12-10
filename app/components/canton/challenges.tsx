"use client";
/** Direct challenges on Canton: a stake on one side of a public binary
 * market that only the invited wallet can take, outside the order book and
 * with no fee (`MarketReserve_CreateChallenge`, `Challenge_Accept`,
 * `Challenge_Cancel`, `Challenge_Expire`). */
import Link from "next/link";
import { useId, useState } from "react";
import { useI18n } from "../preferences-provider";
import { useCantonWallet } from "../canton-wallet-provider";
import { PartyName } from "../social/party-name";
import { useCantonTrading } from "./trading-provider";
import { ActionButton, marketLabel, marketRouteId } from "./trading-ui";
import {
  challengeQuote,
  challengeSides,
  marketKey,
  obj,
  sameMarket,
  text,
  type Contract,
  type RecordValue,
} from "../../lib/canton/model";

/** True while a challenge's market still trades: its market record is Open
 * and before the close time. */
function trading(contracts: Contract[], challenge: Contract) {
  const key = marketKey(challenge.data);
  return contracts.some(
    (c) =>
      c.kind === "BinaryMarket" &&
      sameMarket(c, key) &&
      c.data.status === "Open" &&
      Date.parse(text(obj(c.data.terms).closeAt)) > Date.now(),
  );
}

/** The new-challenge form on a public market page, for its live reserve. */
export function ChallengeForm({
  reserve,
  terms,
}: {
  reserve: Contract;
  terms: RecordValue;
}) {
  const s = useCantonTrading(),
    { t } = useI18n(),
    id = useId(),
    [invitee, setInvitee] = useState(""),
    [price, setPrice] = useState(""),
    [quantity, setQuantity] = useState(""),
    [outcome, setOutcome] = useState("Yes");
  let quote: ReturnType<typeof challengeQuote> | null = null;
  try {
    quote = challengeQuote(
      price,
      quantity,
      text(terms.priceTick),
      text(terms.quantityLot),
      text(reserve.data.assetDecimals),
    );
  } catch {}
  const collateral = text(obj(terms.collateral).id);
  return (
    <form
      className="canton-panel canton-form canton-ticket"
      onSubmit={(e) => {
        e.preventDefault();
        void s
          .execute({
            action: "challenge",
            target: reserve.id,
            values: { invitee, price, quantity, outcome },
          })
          .then(() => {
            setPrice("");
            setQuantity("");
          })
          .catch(() => {});
      }}
    >
      <h2>{t("Challenge")}</h2>
      <p>
        {t(
          "A stake on one side that only the invited wallet can take. No fee, and the order book is not used.",
        )}
      </p>
      <fieldset
        disabled={s.busy || s.syncing || !s.catalog?.deployment.trading}
      >
        <label htmlFor={`${id}-invitee`}>
          {t("Invited wallet")}
          <input
            id={`${id}-invitee`}
            value={invitee}
            onChange={(e) => setInvitee(e.target.value)}
            autoComplete="off"
            required
          />
        </label>
        <div
          className="canton-segment canton-segment-outcome"
          role="radiogroup"
          aria-label={t("You say")}
        >
          {["Yes", "No"].map((o) => (
            <label key={o} data-outcome={o}>
              <input
                type="radio"
                name={`${id}-outcome`}
                value={o}
                checked={outcome === o}
                onChange={() => setOutcome(o)}
              />
              <span>{o.toUpperCase()}</span>
            </label>
          ))}
        </div>
        <label htmlFor={`${id}-price`}>
          {t("Price")}
          <input
            id={`${id}-price`}
            value={price}
            onChange={(e) => setPrice(e.target.value)}
            inputMode="decimal"
            placeholder="0.60"
            required
          />
        </label>
        <label htmlFor={`${id}-quantity`}>
          {t("Contracts")}
          <input
            id={`${id}-quantity`}
            value={quantity}
            onChange={(e) => setQuantity(e.target.value)}
            inputMode="numeric"
            placeholder={text(terms.quantityLot)}
            required
          />
        </label>
        {quote ? (
          <p className="canton-order-summary">
            {t("You put in")}: <strong>{quote.mine}</strong> {collateral} ·{" "}
            {t("Your friend puts in")}: {quote.theirs} {collateral} ·{" "}
            {t("Winner takes")}: {quote.payout} {collateral}
          </p>
        ) : null}
        <button
          className="canton-action"
          data-outcome={outcome}
          disabled={!quote}
          type="submit"
        >
          {t("Send challenge")}
        </button>
      </fieldset>
    </form>
  );
}

/** Show sent and received challenges and private receipts. Actions apply only
 * to active offers and are scoped to the challenger, invitee or operator. */
export function ChallengeRows({
  challenges,
  showMarket = false,
}: {
  challenges: Contract[];
  showMarket?: boolean;
}) {
  const s = useCantonTrading(),
    { state: wallet } = useCantonWallet(),
    { t } = useI18n();
  const party = wallet.session?.partyId,
    contracts = s.catalog?.contracts ?? [],
    operator = !!party && party === s.catalog?.deployment.operator;
  return (
    <div className="canton-table-wrap">
      <table>
        <thead>
          <tr>
            {[
              ...(showMarket ? ["Market"] : []),
              "Challenge",
              "You say",
              "Contracts",
              "You put in",
              "They put in",
              "Status",
              "Actions",
            ].map((label) => (
              <th key={label}>{t(label)}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {challenges.map((c) => {
            // The operator sees every challenge: it reads them as the
            // challenger would.
            const received = c.data.invitee === party,
              involved = received || c.data.challenger === party,
              sides = challengeSides(
                c,
                involved ? party : text(c.data.challenger),
              ),
              actionable = c.kind === "Challenge",
              open = actionable && trading(contracts, c),
              status = actionable ? "Open" : text(c.data.disposition);
            return (
              <tr key={c.id}>
                {showMarket ? (
                  <td>
                    <Link href={`/canton/markets/${marketRouteId(c.data)}`}>
                      {marketLabel(contracts, marketKey(c.data))}
                    </Link>
                  </td>
                ) : null}
                <td>
                  {involved ? (
                    <>
                      {t(sides.sent ? "Sent to" : "From")}{" "}
                      <PartyName party={sides.other} />
                    </>
                  ) : (
                    <>
                      <PartyName party={text(c.data.challenger)} /> →{" "}
                      <PartyName party={text(c.data.invitee)} />
                    </>
                  )}
                </td>
                <td>
                  <span
                    className={`ui-badge ${sides.outcome === "Yes" ? "ui-badge-yes" : "ui-badge-no"}`}
                  >
                    {sides.outcome.toUpperCase()}
                  </span>
                </td>
                <td className="ui-num">{text(c.data.quantity)}</td>
                <td className="ui-num">{sides.mine}</td>
                <td className="ui-num">{sides.theirs}</td>
                <td>{t(status)}</td>
                <td>
                  {received && open ? (
                    <ActionButton
                      label="Take the other side"
                      intent={{ action: "acceptChallenge", target: c.id }}
                    />
                  ) : null}
                  {actionable && involved && sides.sent ? (
                    <ActionButton
                      label="Take it back"
                      intent={{ action: "cancelChallenge", target: c.id }}
                    />
                  ) : null}
                  {actionable && operator && !open ? (
                    <ActionButton
                      label="Return stake"
                      intent={{ action: "expireChallenge", target: c.id }}
                    />
                  ) : null}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {!challenges.length ? (
        <p className="canton-empty">
          {t(showMarket ? "No challenges." : "No open challenges.")}
        </p>
      ) : null}
    </div>
  );
}
