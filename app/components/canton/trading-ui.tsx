"use client";
import Link from "next/link";
import { useId, useState, type ReactNode } from "react";
import { useI18n } from "../preferences-provider";
import { useCantonWallet } from "../canton-wallet-provider";
import { useCantonTrading } from "./trading-provider";
import { CantonDeploymentNotice, CantonPageHeading } from "./workspace";
import {
  amount,
  integer,
  clubScoped,
  factoryRefKey,
  finalRecord,
  marketKey,
  obj,
  impliedQuotes,
  isMulti,
  liveFixture,
  liveOperators,
  liveSeconds,
  orderQuote,
  raw,
  resolverEligible,
  resultOutcome,
  sameMarket,
  strandedAt,
  text,
  voided,
  type Contract,
  type RecordValue,
} from "../../lib/canton/model";
import { assetRows } from "../../lib/canton/portfolio";
import {
  accessPolicy,
  excludedBy,
  mayCreate,
  type Intent,
} from "../../lib/canton/commands";
import { walletError } from "../../lib/console-wallet";
import { ResolutionPolicy } from "../resolution-policy";
import { MultiMarketDetail } from "./multi-market";
import { ChallengeForm, ChallengeRows } from "./challenges";
import { multiPositions } from "../../lib/canton/multi";

export function TradingFrame({
  title,
  children,
  tools,
  level = 1,
}: {
  title: string;
  children: ReactNode;
  tools?: ReactNode;
  level?: 1 | 2;
}) {
  const s = useCantonTrading(),
    { t } = useI18n();
  return (
    <>
      <CantonPageHeading title={title} level={level}>
        <div className="canton-toolbar">
          {tools}
          <button
            type="button"
            className="canton-refresh"
            onClick={() => void s.refresh()}
            disabled={s.loading || s.busy}
          >
            {t("Refresh")}
          </button>
        </div>
      </CantonPageHeading>
      {s.error ? (
        <p className="canton-message" role="alert">
          {s.error}
        </p>
      ) : null}
      {s.result ? (
        <p className="canton-message" role="status">
          {t("Transaction confirmed")}: <code>{s.result}</code>
        </p>
      ) : null}
      {s.syncing ? (
        <p className="canton-message" role="status">
          {t("Transaction confirmed. Refresh to synchronize the ledger view.")}
        </p>
      ) : null}
      {s.loading ? (
        <p role="status">{t("Loading")}</p>
      ) : !s.catalog ? (
        s.error ? null : (
          <CantonDeploymentNotice />
        )
      ) : (
        <>
          {!s.catalog.deployment.trading ? (
            <p className="canton-message">
              {t("Transactions disabled until deployment verification.")}
            </p>
          ) : null}
          {children}
        </>
      )}
    </>
  );
}
export function ActionButton({
  label,
  intent,
  disabled = false,
}: {
  label: string;
  intent: Intent;
  disabled?: boolean;
}) {
  const s = useCantonTrading(),
    { t } = useI18n();
  return (
    <button
      className="canton-action"
      type="button"
      disabled={
        disabled ||
        s.busy ||
        s.loading ||
        s.syncing ||
        !s.catalog?.deployment.trading
      }
      onClick={() => void s.execute(intent).catch(() => {})}
    >
      {t(label)}
    </button>
  );
}
export type Field = {
  name: string;
  label: string;
  type?: string;
  value?: string;
  optional?: boolean;
  options?: { value: string; label: string }[];
};
export function ActionForm({
  label,
  fields,
  build,
  disabled = false,
}: {
  label: string;
  fields: Field[];
  disabled?: boolean;
  build: (values: Record<string, string>) => Intent;
}) {
  const s = useCantonTrading(),
    { t } = useI18n(),
    id = useId(),
    [error, setError] = useState("");
  return (
    <form
      className="canton-form"
      onSubmit={async (e) => {
        e.preventDefault();
        const values = Object.fromEntries(
          new FormData(e.currentTarget),
        ) as Record<string, string>;
        setError("");
        try {
          await s.execute(build(values));
        } catch (e) {
          setError(walletError(e));
        }
      }}
    >
      <fieldset
        disabled={
          disabled ||
          s.busy ||
          s.loading ||
          s.syncing ||
          !s.catalog?.deployment.trading
        }
      >
        {fields.map((f) => (
          <label key={f.name} htmlFor={`${id}-${f.name}`}>
            {t(f.label)}
            {f.options ? (
              <select
                id={`${id}-${f.name}`}
                name={f.name}
                defaultValue={f.value}
                required={!f.optional}
              >
                {f.options.map((o) => (
                  <option key={o.value} value={o.value}>
                    {t(o.label)}
                  </option>
                ))}
              </select>
            ) : f.type === "textarea" ? (
              <textarea
                id={`${id}-${f.name}`}
                name={f.name}
                defaultValue={f.value}
                required={!f.optional}
                rows={3}
              />
            ) : (
              <input
                id={`${id}-${f.name}`}
                name={f.name}
                type={f.type ?? "text"}
                defaultValue={f.value}
                required={!f.optional}
                autoComplete="off"
              />
            )}
          </label>
        ))}
        <button className="canton-action" type="submit">
          {t(s.busy ? "Awaiting wallet approval" : label)}
        </button>
      </fieldset>
      {error ? <p role="alert">{error}</p> : null}
    </form>
  );
}
export function marketRecord(c: Contract): RecordValue {
  return finalRecord(c);
}
export function marketRecords(contracts: Contract[]) {
  const result = new Map<string, Contract>();
  for (const kind of [
    "BinaryMarket",
    "ResolutionProposal",
    "DisputedProposal",
    "FinalResolution",
    "MultiMarket",
    "MultiProposal",
    "DisputedMultiProposal",
    "MultiFinal",
  ])
    for (const c of contracts.filter((c) => c.kind === kind))
      result.set(marketKey(marketRecord(c)), c);
  return [...result.values()];
}
export function marketLabel(contracts: Contract[], key: string) {
  const market = marketRecords(contracts).find(
    (c) => marketKey(marketRecord(c)) === key,
  );
  return market ? text(obj(marketRecord(market).terms).question) : "Market";
}
/** Route id of a market: protocol-root markets keep their number; factory
 * markets are prefixed with their factory, since numbers repeat per factory. */
export function marketRouteId(record: RecordValue): string {
  const k = obj(record.key ?? record),
    scope = record.key ? k.scope : record.factory,
    id = text(k.marketId);
  return scope
    ? `f-${text(obj(scope).factoryId).replace(/[^A-Za-z0-9_]/g, "_")}-${id}`
    : id;
}
export function marketLink(c: Contract) {
  return `/canton/markets/${marketRouteId(marketRecord(c))}`;
}
/** The factory instance that issued a scoped market record, if any. */
export function issuingFactory(contracts: Contract[], record: RecordValue) {
  const scope = record.key ? obj(record.key).scope : record.factory;
  if (!scope) return undefined;
  const wanted = factoryRefKey(scope);
  return contracts.find(
    (c) =>
      c.kind === "OutcomiaMarketFactory" &&
      factoryRefKey(c.data.ref) === wanted,
  );
}
export function MarketList() {
  const s = useCantonTrading(),
    { state: wallet } = useCantonWallet(),
    { t } = useI18n();
  const admin = s.catalog?.contracts.find((c) => c.kind === "Protocol")?.data
    .admins;
  const party = wallet.session?.partyId;
  const canManage =
    (Array.isArray(admin) && admin.includes(party)) ||
    (!!party &&
      (s.catalog?.contracts ?? []).some(
        (c) =>
          c.kind === "OutcomiaMarketFactory" && mayCreate(c.data.policy, party),
      ));
  // Club markets are listed on their club pages.
  const contracts = s.catalog?.contracts ?? [],
    markets = marketRecords(contracts).filter(
      (c) => !clubScoped(contracts, marketRecord(c)),
    );
  return (
    <TradingFrame
      title="Predictions"
      tools={
        canManage ? (
          <Link href="/canton/manage">{t("Manage markets")}</Link>
        ) : null
      }
    >
      <div className="canton-market-list">
        {markets.map((c) => {
          const data = marketRecord(c),
            terms = obj(data.terms);
          return (
            <Link className="canton-market-row" href={marketLink(c)} key={c.id}>
              <h2>{text(terms.question)}</h2>
              <span>
                <span
                  className={`ui-badge ${
                    c.kind === "FinalResolution" || c.kind === "MultiFinal"
                      ? ""
                      : c.kind === "ResolutionProposal" ||
                          c.kind === "MultiProposal" ||
                          c.kind === "DisputedProposal" ||
                          c.kind === "DisputedMultiProposal"
                        ? "ui-badge-warn"
                        : data.status === "Open"
                          ? "ui-badge-accent"
                          : ""
                  }`}
                >
                  {t(
                    voided(c)
                      ? "Voided"
                      : c.kind === "FinalResolution" || c.kind === "MultiFinal"
                        ? "Finalized"
                        : c.kind === "DisputedProposal" ||
                            c.kind === "DisputedMultiProposal"
                          ? "Disputed"
                          : c.kind === "ResolutionProposal" ||
                              c.kind === "MultiProposal"
                            ? "Review period"
                            : String(data.status),
                  )}
                </span>
                {Array.isArray(terms.outcomes) ? (
                  <span className="ui-badge">
                    {t("{value0} outcomes", {
                      value0: String(terms.outcomes.length),
                    })}
                  </span>
                ) : null}
                <span className="ui-num">{text(obj(terms.collateral).id)}</span>
                {data.access ? (
                  <span className="ui-badge">{t("Invite only")}</span>
                ) : null}
              </span>
            </Link>
          );
        })}
        {s.catalog && !markets.length ? <p>{t("No markets yet.")}</p> : null}
      </div>
    </TradingFrame>
  );
}
export function OrdersList() {
  const s = useCantonTrading(),
    { state: wallet } = useCantonWallet(),
    { t } = useI18n();
  const orders = s.owned.filter(
    (c) => c.kind === "LimitOrder" && c.data.owner === wallet.session?.partyId,
  );
  return (
    <TradingFrame title="Orders">
      <div className="canton-table-wrap">
        <table>
          <thead>
            <tr>
              {[
                "Market",
                "Outcome",
                "Side",
                "Price",
                "Remaining",
                "Actions",
              ].map((label) => (
                <th key={label}>{t(label)}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {orders.map((c) => (
              <tr key={c.id}>
                <td>
                  <Link href={`/canton/markets/${marketRouteId(c.data)}`}>
                    {marketLabel(s.catalog?.contracts ?? [], marketKey(c.data))}
                  </Link>
                </td>
                <td>{t(String(c.data.outcome))}</td>
                <td>{t(c.data.side === "Buy" ? "Buy" : "Sell")}</td>
                <td>{text(c.data.price)}</td>
                <td>{text(c.data.quantity)}</td>
                <td>
                  <ActionButton
                    label="Cancel"
                    intent={{ action: "cancel", target: c.id }}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!orders.length ? (
          <p className="canton-empty">{t("No open orders.")}</p>
        ) : null}
      </div>
      <h2>{t("My challenges")}</h2>
      <ChallengeRows
        challenges={s.owned.filter(
          (c) => c.kind === "Challenge" || c.kind === "ChallengeResult",
        )}
        showMarket
      />
    </TradingFrame>
  );
}
export function PositionsList() {
  const s = useCantonTrading(),
    { state: wallet } = useCantonWallet(),
    { t } = useI18n();
  const groups = new Map<string, Contract[]>();
  for (const c of s.owned.filter(
    (c) => c.kind === "PositionLot" && c.data.owner === wallet.session?.partyId,
  )) {
    const key = marketKey(c.data);
    groups.set(key, [...(groups.get(key) ?? []), c]);
  }
  const multi = multiPositions(
    s.catalog?.contracts ?? [],
    s.owned,
    wallet.session?.partyId,
  );
  return (
    <TradingFrame title="Positions">
      <div className="canton-market-list">
        {[...groups].map(([key, lots]) => {
          const settled = s.catalog?.contracts.find(
              (c) => c.kind === "SettledReserve" && sameMarket(c, key),
            ),
            yes = lots.reduce((v, c) => v + integer(c.data.yes), BigInt(0)),
            no = lots.reduce((v, c) => v + integer(c.data.no), BigInt(0));
          return (
            <section className="canton-position" key={key}>
              <div className="canton-position-main">
                <Link
                  className="canton-position-title"
                  href={`/canton/markets/${marketRouteId(lots[0].data)}`}
                >
                  {marketLabel(s.catalog?.contracts ?? [], key)}
                </Link>
                <span className="canton-position-holdings">
                  <span className="ui-badge ui-badge-yes">
                    YES <span className="ui-num">{yes.toString()}</span>
                  </span>
                  <span className="ui-badge ui-badge-no">
                    NO <span className="ui-num">{no.toString()}</span>
                  </span>
                </span>
              </div>
              {settled ? (
                <div className="canton-position-action">
                  <span className="ui-stat">
                    <span>{t("Next claim")}</span>
                    <strong>
                      {claimValue(settled, lots.slice(0, 16))}{" "}
                      {text(obj(obj(settled.data.terms).collateral).id)}
                    </strong>
                  </span>
                  <ActionButton
                    label={
                      claimValue(settled, lots.slice(0, 16)) === "0"
                        ? "Clear positions"
                        : "Claim"
                    }
                    intent={{ action: "redeem", target: settled.id }}
                  />
                </div>
              ) : (
                <span className="ui-badge">
                  {t("Awaiting final settlement")}
                </span>
              )}
            </section>
          );
        })}
        {multi.map((p) => (
          <section className="canton-position" key={p.key}>
            <div className="canton-position-main">
              <Link
                className="canton-position-title"
                href={`/canton/markets/${marketRouteId(p.lots[0].data)}`}
              >
                {marketLabel(s.catalog?.contracts ?? [], p.key)}
              </Link>
              <span className="canton-position-holdings">
                {p.holdings
                  .filter((h) => h.count > BigInt(0))
                  .map((h) => (
                    <span className="ui-badge" key={h.label}>
                      {h.label}{" "}
                      <span className="ui-num">{h.count.toString()}</span>
                    </span>
                  ))}
              </span>
            </div>
            {p.claim ? (
              <div className="canton-position-action">
                <span className="ui-stat">
                  <span>{t("Next claim")}</span>
                  <strong>
                    {p.claim.value} {p.collateral}
                  </strong>
                </span>
                <ActionButton
                  label={p.claim.value === "0" ? "Clear positions" : "Claim"}
                  intent={{ action: "multiRedeem", target: p.claim.settled }}
                />
              </div>
            ) : (
              <span className="ui-badge">{t("Awaiting final settlement")}</span>
            )}
          </section>
        ))}
        {!groups.size && !multi.length ? (
          <p className="canton-empty">{t("No positions yet.")}</p>
        ) : null}
      </div>
    </TradingFrame>
  );
}
function claimValue(reserve: Contract, lots: Contract[]) {
  const yes = lots.reduce((v, c) => v + integer(c.data.yes), BigInt(0)),
    no = lots.reduce((v, c) => v + integer(c.data.no), BigInt(0));
  const units = BigInt("10000000000");
  return amount(
    reserve.data.outcome === "YesWins"
      ? yes * units
      : reserve.data.outcome === "NoWins"
        ? no * units
        : ((yes + no) * units) / BigInt(2),
  );
}
export function Balances() {
  const s = useCantonTrading(),
    { state: wallet } = useCantonWallet(),
    { t } = useI18n();
  const rows = assetRows(
    s.catalog?.contracts ?? [],
    s.owned,
    wallet.session?.partyId ?? "",
  );
  // Forfeited dispute bonds this wallet (the treasury) may claim.
  const forfeits = s.owned.filter(
    (c) =>
      c.kind === "BondForfeit" &&
      c.data.beneficiary === wallet.session?.partyId,
  );
  return (
    <TradingFrame title="Trading balances" level={2}>
      {forfeits.length ? (
        <section className="canton-panel">
          <h3>{t("Forfeited dispute bonds")}</h3>
          <ul>
            {forfeits.map((f) => (
              <li key={f.id}>
                <span className="ui-num">
                  {text(f.data.amount)} {text(obj(f.data.instrument).id)}
                </span>{" "}
                <ActionButton
                  label="Claim"
                  intent={{ action: "claimBond", target: f.id }}
                />
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <div className="canton-balances">
        {rows.map(({ key, instrument, admission, balance }) => {
          return (
            <section className="canton-panel canton-balance" key={key}>
              <header className="canton-balance-head">
                <h3>{text(instrument.id)}</h3>
                {balance ? (
                  <div className="ui-stat">
                    <span>{t("Available")}</span>
                    <strong>{text(balance.data.available)}</strong>
                  </div>
                ) : null}
              </header>
              {balance ? (
                <div className="canton-balance-actions">
                  <ActionForm
                    label="Deposit"
                    disabled={!admission}
                    fields={[{ name: "amount", label: "Amount" }]}
                    build={(v) => ({
                      action: "deposit",
                      target: balance.id,
                      values: v,
                    })}
                  />
                  <ActionForm
                    label="Withdraw"
                    disabled={raw(balance.data.available) === BigInt(0)}
                    fields={[{ name: "amount", label: "Amount" }]}
                    build={(v) => ({
                      action: "withdraw",
                      target: balance.id,
                      values: v,
                    })}
                  />
                </div>
              ) : admission ? (
                <ActionButton
                  label="Initialize balance"
                  intent={{ action: "enroll", target: admission.id }}
                />
              ) : null}
            </section>
          );
        })}
      </div>
    </TradingFrame>
  );
}
export function MarketDetail({ marketId }: { marketId: string }) {
  const s = useCantonTrading(),
    { state: wallet } = useCantonWallet(),
    { t, locale } = useI18n(),
    [tab, setTab] = useState("Trade");
  const current = marketRecords(s.catalog?.contracts ?? []).find(
    (c) => marketRouteId(marketRecord(c)) === marketId,
  );
  if (!current)
    return (
      <TradingFrame title="Market">
        <p>{t("Market unavailable. Refresh and try again.")}</p>
      </TradingFrame>
    );
  if (isMulti(current)) return <MultiMarketDetail current={current} />;
  const data = marketRecord(current),
    terms = obj(data.terms),
    key = marketKey(data),
    contracts = s.catalog?.contracts.filter((c) => sameMarket(c, key)) ?? [],
    book = contracts.find((c) => c.kind === "OrderBook"),
    reserve = contracts.find((c) => c.kind === "MarketReserve"),
    settled = contracts.find((c) => c.kind === "SettledReserve");
  const policy = s.catalog?.contracts.find((c) => c.kind === "Protocol"),
    party = wallet.session?.partyId,
    admins = policy?.data.admins;
  const admin = Array.isArray(admins) && admins.includes(party),
    operator = party === s.catalog?.deployment.operator;
  // Factory markets are managed by the issuing factory's current admins only.
  const factory = issuingFactory(s.catalog?.contracts ?? [], data),
    scoped = Boolean(data.key ? obj(data.key).scope : data.factory),
    factoryAdmin =
      !!factory &&
      Array.isArray(factory.data.admins) &&
      factory.data.admins.includes(party);
  // Disputes are ruled by a protocol admin with no part in the market: not
  // its creator, a resolver, the disputer or an admin of its factory.
  const ruler =
    current.kind === "DisputedProposal" &&
    admin &&
    !!party &&
    ![
      data.creator,
      data.proposedBy,
      current.data.disputer,
      terms.fallback ? obj(terms.fallback).resolver : null,
    ].includes(party) &&
    !(scoped && factoryAdmin);
  // A market nobody resolved is voided 60 days after its resolution time by
  // a protocol admin with no role in it: not its creator, its fallback
  // resolver or an admin of its factory.
  const voider =
    current.kind === "BinaryMarket" &&
    admin &&
    !!party &&
    ![
      data.creator,
      terms.fallback ? obj(terms.fallback).resolver : null,
    ].includes(party) &&
    !(scoped && factoryAdmin);
  const settings = s.catalog?.contracts.find(
    (c) => c.kind === "DisputeSettings",
  );
  // GameDay live: admins and live operators run the match on this market.
  const fixture = liveFixture(current),
    runner =
      !!fixture &&
      !!party &&
      (admin || liveOperators(s.catalog?.contracts ?? []).includes(party));
  // Once trading stops, resting orders the wallet can see (the operator
  // sees them all) are sent back to their owners before reopening.
  const restingOrders = book
    ? (Array.isArray(book.data.orders) ? book.data.orders : []).map((r) =>
        text(obj(r).order),
      )
    : [];
  const liveOrders =
    runner && !(current.kind === "BinaryMarket" && data.status === "Open")
      ? s.owned.filter(
          (c) => c.kind === "LimitOrder" && restingOrders.includes(c.id),
        )
      : [];
  // Live settling and corrections stop once the fallback resolver may act.
  const primary =
    !terms.fallback ||
    Date.now() < Date.parse(text(obj(terms.fallback).availableAt));
  const manage =
    operator ||
    ruler ||
    runner ||
    (scoped
      ? factoryAdmin
      : admin &&
        (data.creator === party ||
          (terms.fallback && obj(terms.fallback).resolver === party)));
  const lots = s.owned.filter(
    (c) =>
      c.kind === "PositionLot" && c.data.owner === party && sameMarket(c, key),
  );
  // Direct challenges: public protocol-root markets only.
  const challengeable = !scoped && data.access == null,
    challenges = s.owned.filter(
      (c) => c.kind === "Challenge" && sameMarket(c, key),
    );
  // Resting orders whose owners left the club or invite list: they cannot
  // fill, so the operator clears them (backing returns to the owner).
  const departed = (() => {
    if (!operator || !book) return [];
    try {
      const access = accessPolicy(
        [...(s.catalog?.contracts ?? []), ...s.owned],
        current,
      );
      if (!access) return [];
      const open = new Set(
        (Array.isArray(book.data.orders) ? book.data.orders : []).map((r) =>
          text(obj(r).order),
        ),
      );
      return s.owned.filter(
        (c) =>
          c.kind === "LimitOrder" &&
          open.has(c.id) &&
          excludedBy(access, text(c.data.owner)),
      );
    } catch {
      return [];
    }
  })();
  return (
    <TradingFrame
      title={text(terms.question)}
      tools={<Link href="/canton/markets">{t("All markets")}</Link>}
    >
      <div className="canton-market-meta">
        <span>
          {t(
            voided(current)
              ? "Voided"
              : current.kind === "FinalResolution"
                ? "Finalized"
                : current.kind === "DisputedProposal"
                  ? "Disputed"
                  : current.kind === "ResolutionProposal"
                    ? "Review period"
                    : String(data.status),
          )}
        </span>
        <span>{text(obj(terms.collateral).id)}</span>
        {fixture ? (
          <span>
            {t("GameDay live")} ·{" "}
            {t("Match {value0}", { value0: fixture.fixtureId })}
          </span>
        ) : null}
        {current.kind !== "BinaryMarket" ? (
          <strong>{t(resultOutcome(current))}</strong>
        ) : null}
      </div>
      <DisputeStatus
        current={current}
        holder={lots.some(
          (c) => integer(c.data.yes) + integer(c.data.no) > BigInt(0),
        )}
        party={party}
        collateral={text(obj(terms.collateral).id)}
      />
      <StrandedVoid current={current} voider={voider} />
      <nav className="canton-tabs" aria-label={t("Market sections")}>
        {[
          "Trade",
          "Positions",
          ...(challengeable ? ["Challenges"] : []),
          "Rules",
          ...(manage ? ["Manage"] : []),
        ].map((label) => (
          <button
            key={label}
            type="button"
            aria-pressed={tab === label}
            onClick={() => setTab(label)}
          >
            {t(label)}
          </button>
        ))}
      </nav>
      {tab === "Trade" ? (
        <div className="canton-trade">
          <section className="canton-book">
            <h2>{t("Order book")}</h2>
            <table>
              <thead>
                <tr>
                  {["Outcome", "Side", "Price", "Quantity"].map((k) => (
                    <th key={k}>{t(k)}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {[
                  ...(s.catalog?.quotes ?? []).map((q) => ({
                    ...q,
                    via: "",
                  })),
                  ...impliedQuotes(s.catalog?.quotes ?? []),
                ]
                  .filter((q) => q.market === key)
                  .sort((a, b) =>
                    raw(a.price) === raw(b.price)
                      ? 0
                      : raw(a.price) > raw(b.price)
                        ? -1
                        : 1,
                  )
                  .map((q) => (
                    <tr key={`${q.orderId}-${q.via}`}>
                      <td>
                        <span
                          className={`ui-badge ${q.outcome === "Yes" ? "ui-badge-yes" : "ui-badge-no"}`}
                        >
                          {t(q.outcome)}
                        </span>
                      </td>
                      <td>
                        {q.via
                          ? t("{value0} via {value1}", {
                              value0: t(q.side === "Buy" ? "Buy" : "Sell"),
                              value1: t(q.via),
                            })
                          : t(q.side === "Buy" ? "Buy" : "Sell")}
                      </td>
                      <td className="ui-num">{q.price}</td>
                      <td className="ui-num">{q.quantity}</td>
                    </tr>
                  ))}
              </tbody>
            </table>
            {!s.catalog?.quotes.some((q) => q.market === key) ? (
              <p className="canton-empty">{t("No open orders.")}</p>
            ) : null}
          </section>
          {book &&
          current.kind === "BinaryMarket" &&
          data.status === "Open" &&
          Date.parse(text(terms.closeAt)) > Date.now() ? (
            <OrderEntry
              book={book}
              terms={terms}
              rate={String(policy?.data.takerFeeBps)}
            />
          ) : (
            <p className="canton-panel canton-closed">
              {t(
                current.kind === "BinaryMarket" && data.status === "Paused"
                  ? "Paused"
                  : "Trading closed",
              )}
            </p>
          )}
        </div>
      ) : null}
      {tab === "Positions" ? (
        <section className="canton-panel">
          <p>
            YES{" "}
            {lots
              .reduce((v, c) => v + integer(c.data.yes), BigInt(0))
              .toString()}{" "}
            · NO{" "}
            {lots
              .reduce((v, c) => v + integer(c.data.no), BigInt(0))
              .toString()}
          </p>
          {settled && lots.length ? (
            <>
              <p>
                {t("Next claim")}: {claimValue(settled, lots.slice(0, 16))}{" "}
                {text(obj(terms.collateral).id)}
              </p>
              <ActionButton
                label={
                  claimValue(settled, lots.slice(0, 16)) === "0"
                    ? "Clear positions"
                    : "Claim"
                }
                intent={{ action: "redeem", target: settled.id }}
              />
            </>
          ) : null}
          {reserve ? (
            <div className="canton-grid">
              {current.kind === "BinaryMarket" &&
              data.status === "Open" &&
              Date.parse(text(terms.closeAt)) > Date.now() ? (
                <ActionForm
                  label="Create pairs"
                  fields={[
                    {
                      name: "quantity",
                      label: "Contracts",
                      value: String(terms.quantityLot),
                    },
                  ]}
                  build={(v) => ({
                    action: "split",
                    target: reserve.id,
                    values: v,
                  })}
                />
              ) : null}
              <ActionForm
                label="Merge pairs"
                fields={[
                  {
                    name: "quantity",
                    label: "Contracts",
                    value: String(terms.quantityLot),
                  },
                ]}
                build={(v) => ({
                  action: "merge",
                  target: reserve.id,
                  values: v,
                })}
              />
            </div>
          ) : null}
          <Link href="/canton/wallet">{t("Deposit / withdraw")}</Link>
        </section>
      ) : null}
      {tab === "Challenges" && challengeable ? (
        <div className="canton-trade">
          {reserve &&
          current.kind === "BinaryMarket" &&
          data.status === "Open" &&
          Date.parse(text(terms.closeAt)) > Date.now() ? (
            <ChallengeForm reserve={reserve} terms={terms} />
          ) : (
            <p className="canton-panel canton-closed">{t("Trading closed")}</p>
          )}
          <section className="canton-panel">
            <h2>{t("My challenges")}</h2>
            <ChallengeRows challenges={challenges} />
          </section>
        </div>
      ) : null}
      {tab === "Rules" ? (
        <section className="canton-panel">
          <dl>
            {[
              ...Object.entries(obj(terms.rules)),
              ["closeAt", terms.closeAt],
              ["earliestResolutionAt", terms.earliestResolutionAt],
              ["fallback", terms.fallback],
              ["resolutionDelaySeconds", terms.resolutionDelaySeconds],
            ].map(([label, value]) => (
              <div key={String(label)}>
                <dt>{t(ruleLabels[String(label)] ?? String(label))}</dt>
                <dd>
                  {value === null
                    ? "—"
                    : typeof value === "object"
                      ? `${text(obj(value).resolver)} · ${new Date(text(obj(value).availableAt)).toLocaleString(locale, { timeZone: "UTC" }) + " UTC"}${obj(value).deadlineAt ? ` – ${new Date(text(obj(value).deadlineAt)).toLocaleString(locale, { timeZone: "UTC" }) + " UTC"}` : ""}`
                      : ["closeAt", "earliestResolutionAt"].includes(
                            String(label),
                          )
                        ? new Date(String(value)).toLocaleString(locale, {
                            timeZone: "UTC",
                          }) + " UTC"
                        : String(value)}
                </dd>
              </div>
            ))}
          </dl>
          <ResolutionPolicy chain="canton" />
        </section>
      ) : null}
      {tab === "Manage" && manage ? (
        <div className="canton-grid">
          {current.kind === "BinaryMarket" && scoped && factoryAdmin ? (
            <section className="canton-panel">
              {data.status === "Open" ? (
                <ActionForm
                  label="Close market"
                  fields={[{ name: "reason", label: "Reason" }]}
                  build={(v) => ({
                    action: "factoryClose",
                    target: current.id,
                    values: v,
                  })}
                />
              ) : null}
              {Date.now() >=
              Date.parse(text(terms.earliestResolutionAt ?? terms.closeAt)) ? (
                <ResolutionForm action="factoryPropose" target={current.id} />
              ) : null}
            </section>
          ) : null}
          {current.kind === "BinaryMarket" &&
          !scoped &&
          data.creator === party &&
          admin ? (
            <section className="canton-panel">
              {data.status === "Draft" ? (
                <>
                  {!reserve ? (
                    <ActionButton
                      label="Initialize reserve"
                      intent={{ action: "reserve", target: current.id }}
                    />
                  ) : !book ? (
                    <ActionButton
                      label="Initialize order book"
                      intent={{ action: "book", target: current.id }}
                    />
                  ) : (
                    <ActionButton
                      label="Open market"
                      intent={{ action: "open", target: current.id }}
                    />
                  )}
                  <ActionButton
                    label="Cancel draft"
                    intent={{ action: "cancelDraft", target: current.id }}
                  />
                </>
              ) : (
                <>
                  {data.status === "Open" ? (
                    <ActionForm
                      label="Close market"
                      fields={[{ name: "reason", label: "Reason" }]}
                      build={(v) => ({
                        action: "close",
                        target: current.id,
                        values: v,
                      })}
                    />
                  ) : null}
                  {party && resolverEligible(data, party) ? (
                    <ResolutionForm action="propose" target={current.id} />
                  ) : null}
                </>
              )}
              {!fixture &&
              !data.access &&
              (data.status === "Draft" || data.status === "Open") &&
              Number(terms.resolutionDelaySeconds) <= liveSeconds ? (
                <ActionForm
                  label="Make it a GameDay live market"
                  fields={[{ name: "fixtureId", label: "Match ID" }]}
                  build={(v) => ({
                    action: "liveRegister",
                    target: current.id,
                    values: v,
                  })}
                />
              ) : null}
              {settings ? (
                <ActionForm
                  label="Set dispute window"
                  fields={[
                    {
                      name: "minutes",
                      label: "Dispute window (minutes)",
                      value: String(
                        Number(
                          data.disputeWindowSeconds ??
                            settings.data.publicWindowSeconds,
                        ) / 60,
                      ),
                    },
                  ]}
                  build={(v) => ({
                    action: "setDisputeWindow",
                    target: current.id,
                    values: {
                      windowSeconds: String(Math.round(Number(v.minutes) * 60)),
                    },
                  })}
                />
              ) : null}
            </section>
          ) : null}
          {runner ? (
            <section className="canton-panel">
              <h3>{t("Run this match")}</h3>
              {current.kind === "BinaryMarket" && data.status === "Open" ? (
                <ActionButton
                  label="Pause"
                  intent={{ action: "livePause", target: current.id }}
                />
              ) : null}
              {liveOrders.length ? (
                <div className="canton-departed">
                  <h4>
                    {t("Send back {value0} open orders", {
                      value0: String(liveOrders.length),
                    })}
                  </h4>
                  <ul>
                    {liveOrders.map((o) => (
                      <li key={o.id}>
                        <span className="ui-num">
                          {t(text(o.data.side) === "Buy" ? "Buy" : "Sell")}{" "}
                          {t(text(o.data.outcome))} {text(o.data.quantity)} @{" "}
                          {text(o.data.price)}
                        </span>
                        <ActionButton
                          label="Cancel order"
                          intent={{ action: "liveCancel", target: o.id }}
                        />
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
              {current.kind === "BinaryMarket" &&
              data.status === "Paused" &&
              book &&
              !restingOrders.length &&
              Date.parse(text(terms.closeAt)) > Date.now() ? (
                <ActionButton
                  label="Reopen"
                  intent={{ action: "liveResume", target: book.id }}
                />
              ) : null}
              {current.kind === "BinaryMarket" && data.openedAt && primary ? (
                <ResolutionForm action="liveSettle" target={current.id} />
              ) : null}
              {current.kind === "ResolutionProposal" &&
              primary &&
              Date.now() < Date.parse(text(data.finalizableAt)) ? (
                <ResolutionForm action="liveCorrect" target={current.id} />
              ) : null}
            </section>
          ) : null}
          {current.kind === "ResolutionProposal" ? (
            <section className="canton-panel">
              <p>
                {t("Review ends")}: {text(data.finalizableAt)}
              </p>
              <p>
                {t("Dispute window ends")}: {text(data.disputeEndsAt)}
              </p>
              {(scoped
                ? factoryAdmin
                : admin && party && resolverEligible(data, party)) &&
              Date.now() < Date.parse(text(data.finalizableAt)) ? (
                <ResolutionForm action="correct" target={current.id} />
              ) : null}
              {operator &&
              Date.now() >= Date.parse(text(data.finalizableAt)) &&
              Date.now() >= Date.parse(text(data.disputeEndsAt)) ? (
                <ActionButton
                  label="Finalize result"
                  intent={{ action: "finalize", target: current.id }}
                />
              ) : null}
            </section>
          ) : null}
          {current.kind === "BinaryMarket" &&
          !scoped &&
          data.creator !== party &&
          admin &&
          party &&
          resolverEligible(data, party) ? (
            <section className="canton-panel">
              <ResolutionForm action="fallbackPropose" target={current.id} />
            </section>
          ) : null}
          {ruler && Date.now() < Date.parse(text(current.data.expiresAt)) ? (
            <section className="canton-panel">
              <ActionForm
                label="Rule on dispute"
                fields={[
                  {
                    name: "ruling",
                    label: "Ruling",
                    options: [
                      {
                        value: "Uphold",
                        label: t("Uphold: {value0}", {
                          value0: t(String(data.outcome)),
                        }),
                      },
                      ...(["YesWins", "NoWins"] as const)
                        .filter((o) => o !== data.outcome)
                        .map((o) => ({
                          value: o,
                          label: t("Overturn to {value0}", {
                            value0: o === "YesWins" ? "YES" : "NO",
                          }),
                        })),
                      ...(data.outcome !== "Invalid"
                        ? [{ value: "RuleInvalid", label: "Invalid" }]
                        : []),
                    ],
                  },
                ]}
                build={(v) => ({
                  action: "rule",
                  target: current.id,
                  values:
                    v.ruling === "Uphold" || v.ruling === "RuleInvalid"
                      ? { ruling: v.ruling }
                      : { ruling: "Overturn", outcome: v.ruling },
                })}
              />
            </section>
          ) : null}
          {operator && current.kind === "FinalResolution" && reserve ? (
            <ActionButton
              label="Prepare claims"
              intent={{ action: "bind", target: reserve.id }}
            />
          ) : null}
          {operator && book ? (
            <section className="canton-panel">
              <ActionForm
                label="Match next"
                fields={[
                  {
                    name: "outcome",
                    label: "Outcome",
                    options: [
                      { value: "Yes", label: "YES" },
                      { value: "No", label: "NO" },
                    ],
                  },
                ]}
                build={(v) => ({ action: "match", target: book.id, values: v })}
              />
              <ActionForm
                label="Match YES + NO"
                fields={[
                  {
                    name: "side",
                    label: "Side",
                    options: [
                      { value: "Buy", label: "Buys: mint pairs" },
                      { value: "Sell", label: "Sells: merge pairs" },
                    ],
                  },
                ]}
                build={(v) => ({
                  action: "matchComplement",
                  target: book.id,
                  values: v,
                })}
              />
              {departed.length ? (
                <div className="canton-departed">
                  <h3>{t("Orders from departed members")}</h3>
                  <p>
                    {t(
                      "These owners can no longer trade here, so their orders cannot fill. Clearing returns the funds or contracts to each owner.",
                    )}
                  </p>
                  <ul>
                    {departed.map((o) => (
                      <li key={o.id}>
                        <span className="ui-num">
                          {t(text(o.data.side) === "Buy" ? "Buy" : "Sell")}{" "}
                          {t(text(o.data.outcome))} {text(o.data.quantity)} @{" "}
                          {text(o.data.price)}
                        </span>
                        <ActionButton
                          label="Clear order"
                          intent={{ action: "clearDeparted", target: o.id }}
                        />
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
              <p>
                {t("Earned fees")}: {text(obj(book.data.fees).amount)}
              </p>
              <ActionForm
                label="Withdraw fees"
                fields={[{ name: "amount", label: "Amount" }]}
                build={(v) => ({
                  action: "withdrawFees",
                  target: book.id,
                  values: v,
                })}
              />
            </section>
          ) : null}
        </div>
      ) : null}
    </TradingFrame>
  );
}
function OrderEntry({
  book,
  terms,
  rate,
}: {
  book: Contract;
  terms: RecordValue;
  rate: string;
}) {
  const s = useCantonTrading(),
    { t } = useI18n(),
    id = useId(),
    [price, setPrice] = useState(""),
    [quantity, setQuantity] = useState(""),
    [side, setSide] = useState("buy"),
    [outcome, setOutcome] = useState("Yes");
  let quote: ReturnType<typeof orderQuote> | null = null;
  try {
    quote = orderQuote(
      price,
      quantity,
      text(terms.priceTick),
      text(terms.quantityLot),
      rate,
      text(book.data.assetDecimals),
    );
  } catch {}
  return (
    <form
      className="canton-panel canton-form canton-ticket"
      onSubmit={(e) => {
        e.preventDefault();
        void s
          .execute({
            action: side === "buy" ? "buy" : "sell",
            target: book.id,
            values: { price, quantity, outcome },
          })
          .then(() => {
            setPrice("");
            setQuantity("");
          })
          .catch(() => {});
      }}
    >
      <h2>{t("Limit order")}</h2>
      <fieldset
        disabled={s.busy || s.syncing || !s.catalog?.deployment.trading}
      >
        <div
          className="canton-segment canton-segment-outcome"
          role="radiogroup"
          aria-label={t("Outcome")}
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
        <div
          className="canton-segment"
          role="radiogroup"
          aria-label={t("Side")}
        >
          {(["buy", "sell"] as const).map((v) => (
            <label key={v}>
              <input
                type="radio"
                name={`${id}-side`}
                value={v}
                checked={side === v}
                onChange={() => setSide(v)}
              />
              <span>{t(v === "buy" ? "Buy" : "Sell")}</span>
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
            {t(side === "buy" ? "Maximum debit" : "Order value")}:{" "}
            <strong>{side === "buy" ? quote.debit : quote.gross}</strong>{" "}
            {text(obj(terms.collateral).id)} · {t("Fee budget")}: {quote.fee}
          </p>
        ) : null}
        <button
          className="canton-action"
          data-outcome={outcome}
          disabled={!quote}
          type="submit"
        >
          {t(side === "buy" ? "Buy" : "Sell")} {outcome.toUpperCase()}
        </button>
      </fieldset>
    </form>
  );
}
/** Dispute state shown above every tab: the open window and the holder's
 * dispute button, an open dispute's deadlines, or how a dispute ended. */
/** Dispute window, open dispute or ruling of a binary or multi-outcome
 * result. `holder` is whether the wallet holds this market's contracts. */
export function DisputeStatus({
  current,
  holder,
  party,
  collateral,
}: {
  current: Contract;
  holder: boolean;
  party?: string;
  collateral: string;
}) {
  const s = useCantonTrading(),
    { t, locale } = useI18n(),
    [confirm, setConfirm] = useState(false);
  const when = (value: unknown) =>
    new Date(text(value)).toLocaleString(locale, { timeZone: "UTC" }) + " UTC";
  const settings = s.catalog?.contracts.find(
    (c) => c.kind === "DisputeSettings",
  );
  const multi = current.kind.includes("Multi");
  if (
    current.kind === "ResolutionProposal" ||
    current.kind === "MultiProposal"
  ) {
    if (Date.now() >= Date.parse(text(current.data.disputeEndsAt)))
      return (
        <p className="canton-panel canton-dispute">
          {t("The dispute window ended on {value0} with no dispute.", {
            value0: when(current.data.disputeEndsAt),
          })}
        </p>
      );
    return (
      <section className="canton-panel canton-dispute">
        <p>
          {t(
            "Holders can dispute the proposed outcome until {value0}. Payouts wait until then.",
            { value0: when(current.data.disputeEndsAt) },
          )}
        </p>
        {holder && settings ? (
          confirm ? (
            <>
              <p>
                {t(
                  "The bond is refunded if an admin overturns the outcome or rules the market invalid. It goes to the treasury if the outcome is upheld or nobody rules. A market can be disputed once.",
                )}
              </p>
              <ActionButton
                label="Yes, dispute and pay the bond"
                intent={{
                  action: multi ? "multiDispute" : "dispute",
                  target: current.id,
                }}
              />
            </>
          ) : (
            <button
              className="canton-action"
              type="button"
              disabled={!s.catalog?.deployment.trading}
              onClick={() => setConfirm(true)}
            >
              {t("Dispute this outcome (bond {value0})", {
                value0: `${text(settings.data.bondUnits)} ${collateral}`,
              })}
            </button>
          )
        ) : null}
      </section>
    );
  }
  if (
    current.kind === "DisputedProposal" ||
    current.kind === "DisputedMultiProposal"
  ) {
    const proposal = obj(current.data.proposal),
      terms = obj(proposal.terms),
      stakeholder =
        !!party &&
        [
          s.catalog?.deployment.operator,
          proposal.creator,
          proposal.proposedBy,
          current.data.disputer,
          terms.fallback ? obj(terms.fallback).resolver : null,
        ].includes(party);
    return (
      <section className="canton-panel canton-dispute">
        <p>
          {t(
            "Admins rule by {value0}. If nobody rules by {value1}, the market becomes invalid and the bond goes to the treasury.",
            {
              value0: when(current.data.ruleBy),
              value1: when(current.data.expiresAt),
            },
          )}
        </p>
        {stakeholder &&
        Date.now() >= Date.parse(text(current.data.expiresAt)) ? (
          <ActionButton
            label="Expire dispute"
            intent={{
              action: multi ? "multiExpireDispute" : "expireDispute",
              target: current.id,
            }}
          />
        ) : null}
      </section>
    );
  }
  if (voided(current))
    return (
      <p className="canton-panel canton-dispute">
        {t(
          "Voided: nobody proposed an outcome within 60 days, so the market resolved as Invalid.",
        )}
      </p>
    );
  if (
    (current.kind === "FinalResolution" || current.kind === "MultiFinal") &&
    current.data.dispute
  ) {
    const record = obj(current.data.dispute),
      ruling = record.ruling
        ? String(obj(record.ruling).tag).replace(/^Multi/, "")
        : null;
    return (
      <p className="canton-panel canton-dispute">
        {t(
          ruling === "Uphold"
            ? "Dispute upheld: the proposed outcome stands"
            : ruling === "Overturn"
              ? "Dispute won: an admin chose another outcome"
              : ruling === "RuleInvalid"
                ? "Dispute won: an admin ruled the market invalid"
                : "No admin ruled in time, so the market is invalid and the bond went to the treasury.",
        )}
      </p>
    );
  }
  return null;
}
/** A market past its resolution time with no proposal: when it can be voided
 * and, for an admin with no role in it, the button. The ledger enforces every
 * rule (outcomia-canton docs/resolution.md, Stranded markets). */
export function StrandedVoid({
  current,
  voider,
}: {
  current: Contract;
  voider: boolean;
}) {
  const s = useCantonTrading(),
    { t, locale } = useI18n(),
    [confirm, setConfirm] = useState(false);
  if (
    (current.kind !== "BinaryMarket" && current.kind !== "MultiMarket") ||
    current.data.openedAt == null
  )
    return null;
  const terms = obj(current.data.terms),
    now = Date.now();
  if (
    now < Date.parse(text(terms.closeAt)) ||
    now < Date.parse(text(terms.earliestResolutionAt ?? terms.closeAt))
  )
    return null;
  const at = strandedAt(terms);
  return (
    <section
      className="canton-panel canton-dispute"
      aria-label={t("Unresolved market")}
    >
      <p>
        {t(
          "Nobody proposed an outcome. From {value0} an admin with no role in this market can void it, and holders get the Invalid payout.",
          {
            value0:
              new Date(at).toLocaleString(locale, { timeZone: "UTC" }) + " UTC",
          },
        )}
      </p>
      {voider && now >= at ? (
        confirm ? (
          <>
            <ActionButton
              label="Yes, resolve it as Invalid"
              intent={{
                action:
                  current.kind === "MultiMarket"
                    ? "multiVoidStranded"
                    : "voidStranded",
                target: current.id,
              }}
            />
            <button
              className="canton-action"
              type="button"
              onClick={() => setConfirm(false)}
            >
              {t("Cancel")}
            </button>
          </>
        ) : (
          <button
            className="canton-action"
            type="button"
            disabled={!s.catalog?.deployment.trading}
            onClick={() => setConfirm(true)}
          >
            {t("Void this market")}
          </button>
        )
      ) : null}
    </section>
  );
}
function ResolutionForm({
  action,
  target,
}: {
  action:
    | "propose"
    | "fallbackPropose"
    | "factoryPropose"
    | "correct"
    | "liveSettle"
    | "liveCorrect";
  target: string;
}) {
  return (
    <ActionForm
      label={
        action === "correct"
          ? "Correct result"
          : action === "liveSettle"
            ? "Stop trading and propose"
            : action === "liveCorrect"
              ? "Correct the result"
              : "Propose result"
      }
      fields={[
        {
          name: "outcome",
          label: "Outcome",
          options: [
            { value: "YesWins", label: "YES" },
            { value: "NoWins", label: "NO" },
            { value: "Invalid", label: "Invalid" },
          ],
        },
        { name: "summary", label: "Evidence", type: "textarea" },
        { name: "documentUri", label: "Evidence URL", type: "url" },
        { name: "documentSha256", label: "SHA-256" },
      ]}
      build={(v) => ({
        action,
        target,
        values: {
          outcome: v.outcome,
          evidence: {
            summary: v.summary,
            documentUri: v.documentUri,
            documentSha256: v.documentSha256,
          },
        },
      })}
    />
  );
}
const ruleLabels: Record<string, string> = {
  yesCriteria: "YES criteria",
  noCriteria: "NO criteria",
  invalidCriteria: "Invalid criteria",
  evidenceRequirements: "Evidence required",
  documentUri: "Rules URL",
  documentSha256: "SHA-256",
  closeAt: "Closes",
  earliestResolutionAt: "Earliest resolution",
  fallback: "Fallback resolver",
  resolutionDelaySeconds: "Review delay (seconds)",
};
