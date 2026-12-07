"use client";
import Link from "next/link";
import { useState } from "react";
import { useCantonWallet } from "../canton-wallet-provider";
import { useCantonTrading } from "./trading-provider";
import {
  ActionButton,
  ActionForm,
  TradingFrame,
  marketLink,
  type Field,
} from "./trading-ui";
import { list, obj, text, type Contract } from "../../lib/canton/model";
import { mayCreate } from "../../lib/canton/commands";
import { parseOutcomes } from "../../lib/canton/multi";
import { useI18n } from "../preferences-provider";
import { PartyName } from "../social/party-name";
export function CantonManage() {
  const s = useCantonTrading(),
    { state: wallet } = useCantonWallet(),
    { t } = useI18n(),
    policy = s.catalog?.contracts.find((c) => c.kind === "Protocol"),
    party = wallet.session?.partyId;
  const admin =
      Array.isArray(policy?.data.admins) && policy.data.admins.includes(party),
    assets =
      s.catalog?.contracts.filter((c) => c.kind === "AssetAdmission") ?? [],
    // Club factories are managed on their club pages.
    factories =
      s.catalog?.contracts.filter(
        (c) =>
          c.kind === "OutcomiaMarketFactory" &&
          obj(c.data.policy).tag !== "ByPolicy",
      ) ?? [];
  // Open disputes, soonest ruling deadline first.
  const disputes = (
      s.catalog?.contracts.filter(
        (c) =>
          c.kind === "DisputedProposal" || c.kind === "DisputedMultiProposal",
      ) ?? []
    ).sort(
      (a, b) =>
        Date.parse(text(a.data.ruleBy)) - Date.parse(text(b.data.ruleBy)),
    ),
    disputeSettings = s.catalog?.contracts.find(
      (c) => c.kind === "DisputeSettings",
    ),
    // GameDay live: one operator list per deployment, created by the operator.
    liveDesk = s.catalog?.contracts.find((c) => c.kind === "LiveOperators"),
    days = (seconds: unknown) => String(Number(text(seconds)) / 86400);
  const fields: Field[] = [
    { name: "question", label: "Question", type: "textarea" },
    {
      name: "asset",
      label: "Collateral",
      options: assets.map((c) => ({
        value: c.id,
        label: text(obj(c.data.instrument).id),
      })),
    },
    { name: "yesCriteria", label: "YES criteria", type: "textarea" },
    { name: "noCriteria", label: "NO criteria", type: "textarea" },
    { name: "invalidCriteria", label: "Invalid criteria", type: "textarea" },
    {
      name: "evidenceRequirements",
      label: "Evidence required",
      type: "textarea",
    },
    { name: "documentUri", label: "Rules URL", type: "url" },
    { name: "documentSha256", label: "SHA-256" },
    { name: "closeAt", label: "Closes", type: "datetime-local" },
    {
      name: "earliestResolutionAt",
      label: "Earliest resolution",
      type: "datetime-local",
      optional: true,
    },
    { name: "resolver", label: "Fallback resolver", optional: true },
    {
      name: "availableAt",
      label: "Fallback available",
      type: "datetime-local",
      optional: true,
    },
    {
      name: "deadlineAt",
      label: "Fallback deadline",
      type: "datetime-local",
      optional: true,
    },
    {
      name: "resolutionDelaySeconds",
      label: "Review delay (seconds)",
      value: "3600",
    },
    { name: "priceTick", label: "Price increment", value: "0.01" },
    { name: "quantityLot", label: "Contract lot", value: "1" },
  ];
  const at = (v: string) => new Date(v).toISOString();
  return (
    <TradingFrame title="Manage markets">
      {admin && policy ? (
        <>
          <section className="canton-panel">
            <h2>{t("Create market")}</h2>
            <ActionForm
              label="Create draft"
              fields={fields}
              build={(v) => {
                const asset = assets.find((c) => c.id === v.asset);
                if (!asset)
                  throw new Error("Choose an admitted collateral asset.");
                return {
                  action: "create",
                  target: policy.id,
                  values: {
                    terms: {
                      question: v.question,
                      collateral: asset.data.instrument,
                      rules: {
                        yesCriteria: v.yesCriteria,
                        noCriteria: v.noCriteria,
                        invalidCriteria: v.invalidCriteria,
                        evidenceRequirements: v.evidenceRequirements,
                        documentUri: v.documentUri,
                        documentSha256: v.documentSha256,
                      },
                      closeAt: at(v.closeAt),
                      earliestResolutionAt: v.earliestResolutionAt
                        ? at(v.earliestResolutionAt)
                        : null,
                      fallback: v.resolver
                        ? {
                            resolver: v.resolver,
                            availableAt: at(v.availableAt),
                            deadlineAt: v.deadlineAt ? at(v.deadlineAt) : null,
                          }
                        : null,
                      resolutionDelaySeconds: v.resolutionDelaySeconds,
                      priceTick: v.priceTick,
                      quantityLot: v.quantityLot,
                    },
                  },
                };
              }}
            />
          </section>
          <section className="canton-panel">
            <h2>{t("Disputes")}</h2>
            <p>
              {t(
                "Disputes waiting for a ruling, soonest deadline first. Open a market to rule; its creator, resolvers and club admins cannot.",
              )}
            </p>
            {disputes.length ? (
              <ul>
                {disputes.map((c) => (
                  <li key={c.id}>
                    <Link href={marketLink(c)}>
                      {text(obj(obj(c.data.proposal).terms).question)}
                    </Link>{" "}
                    <span className="ui-num">
                      {new Date(text(c.data.ruleBy)).toISOString()}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p>{t("No disputes are waiting for a ruling.")}</p>
            )}
          </section>
          {liveDesk ? (
            <section className="canton-panel">
              <h2>{t("Live operators")}</h2>
              <p>
                {t(
                  "Live operators run GameDay live markets with admins: they pause trading, send back open orders, reopen, and settle or correct results. They never receive funds.",
                )}
              </p>
              {list(liveDesk.data.liveOperators).length ? (
                <ul>
                  {list(liveDesk.data.liveOperators).map((p) => (
                    <li key={text(p)}>
                      <PartyName party={text(p)} />{" "}
                      <ActionButton
                        label="Remove"
                        intent={{
                          action: "liveOperatorRemove",
                          target: liveDesk.id,
                          values: { wallet: text(p) },
                        }}
                      />
                    </li>
                  ))}
                </ul>
              ) : (
                <p>{t("No live operators yet.")}</p>
              )}
              <ActionForm
                label="Add live operator"
                fields={[{ name: "wallet", label: "Wallet" }]}
                build={(v) => ({
                  action: "liveOperatorAdd",
                  target: liveDesk.id,
                  values: { wallet: v.wallet },
                })}
              />
            </section>
          ) : null}
          {party === s.catalog?.deployment.operator ? (
            <div className="canton-grid">
              {disputeSettings ? (
                <section className="canton-panel">
                  <h2>{t("Outcome disputes")}</h2>
                  <p>
                    {t(
                      "Applies to new proposals and disputes. Windows and deadlines already running keep their length.",
                    )}
                  </p>
                  <ActionForm
                    label="Save dispute settings"
                    fields={[
                      {
                        name: "publicWindowDays",
                        label: "Other markets' dispute window (days)",
                        value: days(disputeSettings.data.publicWindowSeconds),
                      },
                      {
                        name: "factoryWindowDays",
                        label: "Club market dispute window (days)",
                        value: days(disputeSettings.data.factoryWindowSeconds),
                      },
                      {
                        name: "bondUnits",
                        label: "Dispute bond (whole collateral tokens)",
                        value: text(disputeSettings.data.bondUnits),
                      },
                      {
                        name: "treasury",
                        label: "Treasury wallet",
                        value: text(disputeSettings.data.treasury),
                      },
                    ]}
                    build={(v) => ({
                      action: "updateDisputes",
                      target: disputeSettings.id,
                      values: v,
                    })}
                  />
                </section>
              ) : null}
              <section className="canton-panel">
                <h2>{t("Taker fee")}</h2>
                <ActionForm
                  label="Update fee"
                  fields={[
                    {
                      name: "amount",
                      label: "Basis points",
                      value: text(policy.data.takerFeeBps),
                    },
                  ]}
                  build={(v) => ({
                    action: "setFee",
                    target: policy.id,
                    values: v,
                  })}
                />
              </section>
              <section className="canton-panel">
                <h2>{t("Administrators")}</h2>
                <ActionForm
                  label="Update administrators"
                  fields={[
                    {
                      name: "admins",
                      label: "Wallet parties",
                      type: "textarea",
                      value: (policy.data.admins as string[]).join("\n"),
                    },
                  ]}
                  build={(v) => ({
                    action: "setAdmins",
                    target: policy.id,
                    values: {
                      admins: v.admins.split(/[\s,]+/).filter(Boolean),
                    },
                  })}
                />
              </section>
            </div>
          ) : null}
        </>
      ) : null}
      {factories.length ? (
        factories.map((factory) => (
          <FactoryManage key={factory.id} factory={factory} party={party} />
        ))
      ) : !admin ? (
        <p>{t("Active administrator required.")}</p>
      ) : null}
    </TradingFrame>
  );
}

const policyLabels: Record<string, string> = {
  AdminsOnly: "Factory admins only",
  Allowlist: "Listed creators",
  AnyParty: "Anyone",
};

/** Market creation and invite lists for one factory instance. The ledger
 * enforces the creation policy, collateral and eligibility; these forms only
 * preflight them. */
function FactoryManage({
  factory,
  party,
}: {
  factory: Contract;
  party?: string;
}) {
  const s = useCantonTrading(),
    { t } = useI18n(),
    policy = obj(factory.data.policy),
    ref = obj(factory.data.ref),
    lists = s.owned.filter(
      (c) => c.kind === "InviteListPolicy" && c.data.manager === party,
    );
  return (
    <section className="canton-panel">
      <h2>
        {t("Factory")}: {text(ref.factoryId)}
      </h2>
      <p>
        {t("Who can create")}: {t(policyLabels[text(policy.tag)] ?? "Unknown")}
      </p>
      <FactoryMarketForm
        factory={factory}
        disabled={!party || !mayCreate(factory.data.policy, party)}
        access={[
          { value: "public", label: "Anyone" },
          ...lists.map((c) => ({
            value: c.id,
            label: `${t("Invite list")} ${text(obj(c.data.ref).policyId)}`,
          })),
        ]}
      />
      <h3>{t("Invite lists")}</h3>
      <ActionForm
        label="Create invite list"
        fields={[
          { name: "parties", label: "Wallet parties", type: "textarea" },
        ]}
        disabled={!party || !mayCreate(factory.data.policy, party)}
        build={(v) => ({
          action: "createInviteList",
          target: factory.id,
          values: { parties: v.parties.split(/[\s,]+/).filter(Boolean) },
        })}
      />
      {lists.map((c) => (
        <ActionForm
          key={c.id}
          label="Update invite list"
          fields={[
            {
              name: "parties",
              label: text(obj(c.data.ref).policyId),
              type: "textarea",
              value: list(c.data.parties).map(text).join("\n"),
            },
          ]}
          build={(v) => ({
            action: "setInvites",
            target: c.id,
            values: { parties: v.parties.split(/[\s,]+/).filter(Boolean) },
          })}
        />
      ))}
    </section>
  );
}

/** Market creation through one factory instance. `access` values are
 * "public", "club" (members-only club market) or an invite list's ID. */
export function FactoryMarketForm({
  factory,
  access,
  disabled = false,
}: {
  factory: Contract;
  access: { value: string; label: string }[];
  disabled?: boolean;
}) {
  const { t } = useI18n(),
    [multi, setMulti] = useState(false);
  const assets = list(factory.data.assets).map((a) => obj(obj(a).instrument));
  const at = (v: string) => new Date(v).toISOString();
  const outcomeFields: Field[] = multi
    ? [
        {
          name: "outcomes",
          label: "Outcomes: one per line, as Label: how it wins (2 to 8)",
          type: "textarea",
        },
      ]
    : [
        { name: "yesCriteria", label: "YES criteria", type: "textarea" },
        { name: "noCriteria", label: "NO criteria", type: "textarea" },
      ];
  return (
    <>
      <nav className="canton-tabs" aria-label={t("Market type")}>
        {[
          { value: false, label: "YES / NO" },
          { value: true, label: "Multiple outcomes" },
        ].map((o) => (
          <button
            key={o.label}
            type="button"
            aria-pressed={multi === o.value}
            onClick={() => setMulti(o.value)}
          >
            {t(o.label)}
          </button>
        ))}
      </nav>
      <ActionForm
        key={multi ? "multi" : "binary"}
        label="Create market"
        fields={[
          { name: "question", label: "Question", type: "textarea" },
          {
            name: "asset",
            label: "Collateral",
            options: assets.map((a, i) => ({
              value: String(i),
              label: text(a.id),
            })),
          },
          ...outcomeFields,
          {
            name: "invalidCriteria",
            label: "Invalid criteria",
            type: "textarea",
          },
          {
            name: "evidenceRequirements",
            label: "Evidence required",
            type: "textarea",
          },
          { name: "documentUri", label: "Rules URL", type: "url" },
          { name: "documentSha256", label: "SHA-256" },
          { name: "closeAt", label: "Closes", type: "datetime-local" },
          {
            name: "earliestResolutionAt",
            label: "Earliest resolution",
            type: "datetime-local",
            optional: true,
          },
          {
            name: "resolutionDelaySeconds",
            label: "Review delay (seconds)",
            value: "3600",
          },
          { name: "priceTick", label: "Price increment", value: "0.01" },
          { name: "quantityLot", label: "Contract lot", value: "1" },
          { name: "access", label: "Who can trade", options: access },
        ]}
        disabled={disabled}
        build={(v) => ({
          action: "factoryCreate",
          target: factory.id,
          values: {
            access:
              v.access === "public"
                ? "public"
                : v.access === "club"
                  ? "club"
                  : "invite",
            policy: v.access,
            terms: {
              question: v.question,
              ...(multi
                ? parseOutcomes(v.outcomes)
                : {
                    outcomes: ["YES", "NO"],
                    outcomeCriteria: [v.yesCriteria, v.noCriteria],
                  }),
              invalidCriteria: v.invalidCriteria,
              evidenceRequirements: v.evidenceRequirements,
              rulesUri: v.documentUri,
              rulesHash: v.documentSha256,
              collateral: assets[Number(v.asset)],
              closeAt: at(v.closeAt),
              earliestResolutionAt: v.earliestResolutionAt
                ? at(v.earliestResolutionAt)
                : null,
              resolutionDelaySeconds: v.resolutionDelaySeconds,
              priceTick: v.priceTick,
              quantityLot: v.quantityLot,
            },
          },
        })}
      />
    </>
  );
}
