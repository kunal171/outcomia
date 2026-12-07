// Disputes on multi-outcome Canton results: the factory window, holder
// disputes with a bond, rulings by a protocol admin outside the factory,
// expiry and the result that pays.
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildPlan } from "../lib/canton/commands.ts";
import {
  decodeContracts,
  finalMultiResult,
  marketKey,
  multiDisputeRuling,
  sameMarket,
} from "../lib/canton/model.ts";
import { registryContext } from "../lib/canton/server.ts";
import {
  d as base,
  instrument,
  terms as binaryTerms,
  c,
  policy,
  balance,
  admission,
  roots,
  disputes,
  event,
} from "./fixtures/canton.mjs";

const d = { ...base, factoryPackageId: "f".repeat(64) };
const hour = 3600 * 1000;
const at = (offset) => new Date(Date.now() + offset).toISOString();
const ref = {
  operator: d.operator,
  namespace: d.namespace,
  factoryId: "public",
};
const key = {
  operator: d.operator,
  protocolName: d.namespace,
  marketId: "3",
  scope: ref,
};
const terms = {
  question: "Which team wins the final?",
  collateral: instrument,
  outcomes: ["Red", "Blue", "Green", "Gold"],
  outcomeCriteria: ["Red wins", "Blue wins", "Green wins", "Gold wins"],
  invalidCriteria: binaryTerms.rules.invalidCriteria,
  evidenceRequirements: binaryTerms.rules.evidenceRequirements,
  documentUri: binaryTerms.rules.documentUri,
  documentSha256: binaryTerms.rules.documentSha256,
  closeAt: "2020-01-01T00:00:00Z",
  earliestResolutionAt: null,
  resolutionDelaySeconds: "3600",
  priceTick: "0.01",
  quantityLot: "1",
};
const evidence = {
  summary: "Official result",
  documentUri: "ar://result",
  documentSha256: "a".repeat(64),
};
// Alice creates and Bob proposes as factory admins; Dave is a factory and
// protocol admin; Carol is a protocol admin outside the factory; Erin holds
// contracts.
const factory = c("OutcomiaMarketFactory", "factory-cid", {
  operator: d.operator,
  vault: d.vault,
  protocolName: d.namespace,
  ref,
  admins: ["alice", "bob", "dave"],
  policy: { tag: "AdminsOnly", value: ["alice"] },
  assets: [{ instrument, admission: "admission" }],
  nextNumber: "4",
  nextPolicyNumber: "1",
});
const admins = {
  ...policy,
  data: { ...policy.data, admins: [d.operator, "alice", "carol", "dave"] },
};
const market = c("MultiMarket", "mmarket", {
  key,
  creator: "alice",
  terms,
  createdAt: "2019-01-01T00:00:00Z",
  openedAt: "2019-01-01T00:00:00Z",
  status: "Open",
  closeReason: null,
  access: null,
});
const proposalData = (extra = {}) => ({
  key,
  creator: "alice",
  terms,
  marketCreatedAt: "2019-01-01T00:00:00Z",
  openedAt: "2019-01-01T00:00:00Z",
  proposedBy: "bob",
  result: { tag: "Winner", value: "1" },
  winnerIndex: "1",
  evidence,
  proposedAt: at(-hour),
  finalizableAt: at(-1),
  revision: "0",
  disputeWindowSeconds: "7200",
  disputeEndsAt: at(hour),
  ...extra,
});
const proposal = (extra) =>
  c("MultiProposal", "mproposal", proposalData(extra));
const escrow = c("BondEscrow", "escrow", {
  operator: d.operator,
  vault: d.vault,
  protocolName: d.namespace,
  owner: "erin",
  instrument,
  factory: "factory",
  amount: "1.0",
  cash: "bond-cash",
  purpose: "dispute",
});
const disputed = (extra = {}, proposalExtra = {}) =>
  c("DisputedMultiProposal", "mdisputed", {
    proposal: proposalData(proposalExtra),
    disputer: "erin",
    bond: "escrow",
    bondAmount: "1.0",
    treasury: "treasury",
    openedAt: at(-hour),
    ruleBy: at(hour),
    expiresAt: at(2 * hour),
    ...extra,
  });
const erinBalance = {
  ...balance,
  id: "erin-balance",
  data: { ...balance.data, owner: "erin" },
};
const erinLot = c("MultiLot", "erin-lot", {
  key,
  vault: d.vault,
  owner: "erin",
  counts: ["1", "0", "0", "0"],
});
const view = (...extra) => ({
  deployment: d,
  contracts: [admins, factory, admission, ...roots, disputes, escrow, ...extra],
  quotes: [],
});
const plan = (party, action, target, values, contracts, owned = []) =>
  buildPlan(party, contracts, owned, { action, target, values });
const args = (p) => p.command.ExerciseCommand.choiceArgument;

test("multi-outcome proposals name the dispute settings", () => {
  const p = plan(
    "bob",
    "multiPropose",
    "mmarket",
    { result: "1", evidence },
    view(market),
  );
  assert.equal(p.command.ExerciseCommand.choice, "Multi_Propose");
  assert.equal(args(p).disputes, "disputes");
  assert.equal(args(p).roles, "factory-cid");
  assert.ok(p.dependencies.includes("disputes"));
  // Without settings the market cannot receive a proposal.
  assert.throws(
    () =>
      plan(
        "bob",
        "multiPropose",
        "mmarket",
        { result: "1", evidence },
        {
          deployment: d,
          contracts: [admins, factory, market],
          quotes: [],
        },
      ),
    /DisputeSettings/,
  );
});

test("multi-outcome finalization waits for the dispute window", () => {
  assert.throws(
    () => plan(d.operator, "multiFinalize", "mproposal", {}, view(proposal())),
    /dispute window is still open/,
  );
  const p = plan(
    d.operator,
    "multiFinalize",
    "mproposal",
    {},
    view(proposal({ disputeEndsAt: at(-1) })),
  );
  assert.equal(p.command.ExerciseCommand.choice, "MultiProposal_Finalize");
});

test("multi-outcome holders dispute inside the window with the bond", () => {
  const p = plan("erin", "multiDispute", "mproposal", {}, view(proposal()), [
    erinBalance,
    erinLot,
  ]);
  assert.equal(p.command.ExerciseCommand.choice, "MultiProposal_Dispute");
  assert.deepEqual(args(p), {
    disputer: "erin",
    settings: "disputes",
    holding: "erin-lot",
    balance: "erin-balance",
  });
  assert.equal(p.context, true);
  // A balance without a lot of this market cannot dispute.
  assert.throws(
    () =>
      plan("erin", "multiDispute", "mproposal", {}, view(proposal()), [
        erinBalance,
      ]),
    /Only holders/,
  );
  const otherMarket = {
    ...erinLot,
    data: { ...erinLot.data, key: { ...key, marketId: "4" } },
  };
  assert.throws(
    () =>
      plan("erin", "multiDispute", "mproposal", {}, view(proposal()), [
        erinBalance,
        otherMarket,
      ]),
    /Only holders/,
  );
  // The bond is 1 whole unit; 0.5 does not cover it.
  const short = {
    ...erinBalance,
    data: { ...erinBalance.data, available: "0.5" },
  };
  assert.throws(
    () =>
      plan("erin", "multiDispute", "mproposal", {}, view(proposal()), [
        short,
        erinLot,
      ]),
    /cannot cover the dispute bond/,
  );
  assert.throws(
    () =>
      plan(
        "erin",
        "multiDispute",
        "mproposal",
        {},
        view(proposal({ disputeEndsAt: at(-1) })),
        [erinBalance, erinLot],
      ),
    /window is closed/,
  );
});

test("multi-outcome rulings come from a protocol admin outside the factory", () => {
  const rule = (party, ruling, record = disputed()) =>
    plan(party, "multiRule", "mdisputed", { ruling }, view(record));
  const p = rule("carol", "2");
  assert.equal(p.command.ExerciseCommand.choice, "DisputedMultiProposal_Rule");
  assert.deepEqual(args(p), {
    admin: "carol",
    roles: "policy",
    scopeRoles: "factory-cid",
    ruling: { tag: "MultiOverturn", value: "2" },
  });
  assert.ok(p.dependencies.includes("escrow"));
  assert.ok(p.dependencies.includes("factory-cid"));
  assert.equal(p.context, true);
  assert.equal(p.disclosureOnly, undefined);
  assert.deepEqual(args(rule("carol", "MultiUphold")).ruling, {
    tag: "MultiUphold",
    value: {},
  });
  assert.deepEqual(args(rule("carol", "MultiRuleInvalid")).ruling, {
    tag: "MultiRuleInvalid",
    value: {},
  });
  // A factory admin, the creator, the proposer, or a non-admin wallet.
  assert.throws(() => rule("dave", "2"), /issuing factory/);
  assert.throws(() => rule("alice", "2"), /cannot rule/);
  assert.throws(() => rule("bob", "2"), /Active administrator/);
  assert.throws(() => rule("frank", "2"), /Active administrator/);
  // An overturn names another valid outcome.
  assert.throws(() => rule("carol", "1"), /another outcome/);
  assert.throws(() => rule("carol", "4"), /Choose uphold/);
  assert.throws(() => rule("carol", "-1"), /Choose uphold/);
  // An invalid proposal can be overturned to any outcome.
  const invalid = disputed(
    {},
    { result: { tag: "InvalidResult", value: {} }, winnerIndex: null },
  );
  assert.deepEqual(args(rule("carol", "1", invalid)).ruling, {
    tag: "MultiOverturn",
    value: "1",
  });
  assert.throws(
    () => rule("carol", "2", disputed({ expiresAt: at(-1) })),
    /ruling period has ended/,
  );
});

test("after the extension a party to a multi-outcome dispute expires it", () => {
  const expire = (party, record) =>
    plan(party, "multiExpireDispute", "mdisputed", {}, view(record));
  assert.throws(() => expire("erin", disputed()), /has not ended/);
  const ended = disputed({ expiresAt: at(-1) });
  const p = expire("erin", ended);
  assert.equal(
    p.command.ExerciseCommand.choice,
    "DisputedMultiProposal_Expire",
  );
  assert.deepEqual(args(p), { actor: "erin" });
  assert.equal(p.context, true);
  assert.equal(p.disclosureOnly, true);
  assert.equal(
    expire(d.operator, ended).command.ExerciseCommand.choice,
    "DisputedMultiProposal_Expire",
  );
  assert.throws(() => expire("carol", ended), /Only a party/);
});

test("a multi-outcome dispute's result replaces the proposed one and decodes", () => {
  const final = (dispute) =>
    c("MultiFinal", "mfinal", {
      proposal: proposalData(),
      finalizedAt: at(0),
      dispute,
    });
  assert.deepEqual(finalMultiResult(final(null)), { winner: 1 });
  const overturned = final({
    disputer: "erin",
    openedAt: at(-hour),
    ruledBy: "carol",
    ruling: { tag: "MultiOverturn", value: "2" },
    result: { tag: "Winner", value: "2" },
    winnerIndex: "2",
    bondRefunded: true,
    clubPenaltyDue: true,
  });
  assert.deepEqual(finalMultiResult(overturned), { winner: 2 });
  assert.deepEqual(
    finalMultiResult(
      final({
        disputer: "erin",
        openedAt: at(-hour),
        ruledBy: null,
        ruling: null,
        result: { tag: "InvalidResult", value: {} },
        winnerIndex: null,
        bondRefunded: false,
        clubPenaltyDue: false,
      }),
    ),
    { winner: null },
  );
  assert.deepEqual(finalMultiResult(disputed()), { winner: 1 });
  const decoded = decodeContracts(
    [event(proposal()), event(disputed()), event(overturned)],
    d,
  );
  assert.deepEqual(
    decoded.map((x) => x.kind),
    ["MultiProposal", "DisputedMultiProposal", "MultiFinal"],
  );
  assert.ok(decoded.every((x) => sameMarket(x, marketKey({ key }))));
  assert.throws(() => decodeContracts([event(disputed({ expiresAt: "" }))], d));
  assert.throws(() =>
    decodeContracts(
      [
        event(
          final({
            disputer: "erin",
            openedAt: at(0),
            result: { tag: "Maybe" },
          }),
        ),
      ],
      d,
    ),
  );
  assert.throws(() => multiDisputeRuling("MultiOverturn", 4));
  assert.throws(() => multiDisputeRuling("4", 4));
});

test("the registry context serves multi-outcome dispute actions", async () => {
  const env = {
    CANTON_PACKAGE_ID: d.packageId,
    CANTON_OPERATOR_PARTY: d.operator,
    CANTON_VAULT_PARTY: d.vault,
    CANTON_PROTOCOL_NAME: d.namespace,
    CANTON_SYNCHRONIZER_ID: d.synchronizerId,
    CANTON_JSON_API_URL: "https://ledger.example",
    CANTON_CATALOG_TOKEN: "test-secret",
    NEXT_PUBLIC_CANTON_NETWORK_ID: d.network,
    CANTON_TRADING_ENABLED: "true",
    CANTON_REGISTRY_CONTEXT_URL: "https://registry.example/context",
  };
  for (const action of ["multiDispute", "multiRule", "multiExpireDispute"]) {
    const value = await registryContext(
      env,
      {
        party: "erin",
        action,
        instrument,
        contractIds: ["mdisputed"],
        command: {
          ExerciseCommand: {
            templateId: `${d.packageId}:Outcomia.MultiOutcome:DisputedMultiProposal`,
            contractId: "mdisputed",
            choice: "x",
            choiceArgument: {},
          },
        },
      },
      async () =>
        new Response(
          JSON.stringify({
            party: "erin",
            network: d.network,
            instrument,
            extraArgs: {},
            disclosedContracts: [],
          }),
        ),
    );
    assert.equal(value.party, "erin");
  }
});
