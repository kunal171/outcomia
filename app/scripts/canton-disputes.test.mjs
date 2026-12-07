// Outcome disputes on Canton: per-market windows, holder disputes with a
// bond, admin rulings, expiry and the treasury's bond claims.
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildPlan } from "../lib/canton/commands.ts";
import {
  decodeContracts,
  disputeRuling,
  marketKey,
  resultOutcome,
  sameMarket,
} from "../lib/canton/model.ts";
import { registryContext } from "../lib/canton/server.ts";
import {
  d,
  key,
  terms,
  c,
  policy,
  market,
  balance,
  position,
  disputes,
  snapshot,
  event,
} from "./fixtures/canton.mjs";

const past = { ...terms, closeAt: "2020-01-01T00:00:00Z" };
const hour = 3600 * 1000;
const at = (offset) => new Date(Date.now() + offset).toISOString();
const evidence = {
  summary: "Official result",
  documentUri: "https://example.com/evidence",
  documentSha256: "b".repeat(64),
};
const proposalData = (extra = {}) => ({
  key,
  creator: "alice",
  terms: past,
  proposedBy: "alice",
  outcome: "YesWins",
  evidence,
  proposedAt: at(-hour),
  finalizableAt: at(-1),
  disputeWindowSeconds: "7200",
  disputeEndsAt: at(hour),
  revision: "0",
  ...extra,
});
const proposal = c("ResolutionProposal", "proposal", proposalData());
const escrow = c("BondEscrow", "escrow", {
  operator: d.operator,
  vault: d.vault,
  protocolName: d.namespace,
  owner: "bob",
  instrument: past.collateral,
  factory: "factory",
  amount: "1.0",
  cash: "bond-cash",
  purpose: "dispute",
});
const disputed = (extra = {}, proposalExtra = {}) =>
  c("DisputedProposal", "disputed", {
    proposal: proposalData(proposalExtra),
    disputer: "bob",
    bond: "escrow",
    bondAmount: "1.0",
    treasury: "treasury",
    openedAt: at(-hour),
    ruleBy: at(hour),
    expiresAt: at(2 * hour),
    ...extra,
  });
const admins = {
  ...policy,
  data: { ...policy.data, admins: ["operator", "alice", "carol"] },
};
const view = (...extra) => ({
  ...snapshot,
  contracts: [admins, disputes, escrow, ...extra],
});
const bobBalance = {
  ...balance,
  id: "bob-balance",
  data: { ...balance.data, owner: "bob" },
};
const bobLot = {
  ...position,
  id: "bob-lot",
  data: { ...position.data, owner: "bob" },
};
const args = (p) => p.command.ExerciseCommand.choiceArgument;

test("every way to propose a result names the dispute settings", () => {
  const closed = {
    ...market,
    data: { ...market.data, terms: past, status: "Closed" },
  };
  const p = buildPlan("alice", view(closed), [], {
    action: "propose",
    target: "market",
    values: { outcome: "YesWins", evidence },
  });
  assert.equal(args(p).disputes, "disputes");
  assert.ok(p.dependencies.includes("disputes"));
  // Without settings the market cannot receive a proposal.
  assert.throws(
    () =>
      buildPlan("alice", { ...snapshot, contracts: [admins, closed] }, [], {
        action: "propose",
        target: "market",
        values: { outcome: "YesWins", evidence },
      }),
    /DisputeSettings/,
  );
});

test("finalization waits for the review delay and the dispute window", () => {
  assert.throws(
    () =>
      buildPlan("operator", view(proposal), [], {
        action: "finalize",
        target: "proposal",
      }),
    /dispute window is still open/,
  );
  const ready = c(
    "ResolutionProposal",
    "proposal",
    proposalData({ disputeEndsAt: at(-1) }),
  );
  assert.equal(
    buildPlan("operator", view(ready), [], {
      action: "finalize",
      target: "proposal",
    }).command.ExerciseCommand.choice,
    "ResolutionProposal_Finalize",
  );
});

test("a market's creator sets its own window from 15 minutes to the regular window", () => {
  const p = buildPlan("alice", view(market), [], {
    action: "setDisputeWindow",
    target: "market",
    values: { windowSeconds: "900" },
  });
  assert.equal(p.command.ExerciseCommand.choice, "Binary_SetDisputeWindow");
  assert.deepEqual(args(p), {
    protocol: "policy",
    disputes: "disputes",
    windowSeconds: "900",
  });
  for (const windowSeconds of ["899", "259201", "1.5", "x"])
    assert.throws(
      () =>
        buildPlan("alice", view(market), [], {
          action: "setDisputeWindow",
          target: "market",
          values: { windowSeconds },
        }),
      /15 minutes/,
    );
  assert.throws(
    () =>
      buildPlan("carol", view(market), [], {
        action: "setDisputeWindow",
        target: "market",
        values: { windowSeconds: "900" },
      }),
    /creator/,
  );
});

test("holders dispute inside the window with a balance that covers the bond", () => {
  const p = buildPlan("bob", view(proposal), [bobBalance, bobLot], {
    action: "dispute",
    target: "proposal",
  });
  assert.equal(p.command.ExerciseCommand.choice, "ResolutionProposal_Dispute");
  assert.deepEqual(args(p), {
    disputer: "bob",
    settings: "disputes",
    holding: "bob-lot",
    balance: "bob-balance",
  });
  assert.equal(p.context, true);
  assert.deepEqual(p.instrument, past.collateral);
  // No lot of this market, an empty lot, or a balance below the bond.
  assert.throws(
    () =>
      buildPlan("bob", view(proposal), [bobBalance], {
        action: "dispute",
        target: "proposal",
      }),
    /holders/,
  );
  const empty = { ...bobLot, data: { ...bobLot.data, yes: "0", no: "0" } };
  assert.throws(
    () =>
      buildPlan("bob", view(proposal), [bobBalance, empty], {
        action: "dispute",
        target: "proposal",
      }),
    /holders/,
  );
  const poor = {
    ...bobBalance,
    data: { ...bobBalance.data, available: "0.99" },
  };
  assert.throws(
    () =>
      buildPlan("bob", view(proposal), [poor, bobLot], {
        action: "dispute",
        target: "proposal",
      }),
    /bond/,
  );
  const closed = c(
    "ResolutionProposal",
    "proposal",
    proposalData({ disputeEndsAt: at(-1) }),
  );
  assert.throws(
    () =>
      buildPlan("bob", view(closed), [bobBalance, bobLot], {
        action: "dispute",
        target: "proposal",
      }),
    /window is closed/,
  );
});

test("rulings come from an admin with no part in the market", () => {
  const target = disputed();
  const rule = (party, values, ...extra) =>
    buildPlan(party, view(target, ...extra), [], {
      action: "rule",
      target: "disputed",
      values,
    });
  const p = rule("carol", { ruling: "Overturn", outcome: "NoWins" });
  assert.equal(p.command.ExerciseCommand.choice, "DisputedProposal_Rule");
  assert.deepEqual(args(p), {
    admin: "carol",
    roles: "policy",
    scopeRoles: null,
    ruling: { tag: "Overturn", value: "NoWins" },
  });
  assert.equal(p.context, true);
  assert.equal(p.disclosureOnly, undefined);
  assert.ok(p.dependencies.includes("escrow"));
  assert.deepEqual(args(rule("carol", { ruling: "Uphold" })).ruling, {
    tag: "Uphold",
    value: {},
  });
  assert.deepEqual(args(rule("carol", { ruling: "RuleInvalid" })).ruling, {
    tag: "RuleInvalid",
    value: {},
  });
  // Overturn must change the outcome; the creator, resolver, disputer and
  // non-admins cannot rule.
  assert.throws(
    () => rule("carol", { ruling: "Overturn", outcome: "YesWins" }),
    /another outcome/,
  );
  assert.throws(
    () => rule("carol", { ruling: "Overturn", outcome: "Invalid" }),
    /overturn/,
  );
  assert.throws(() => rule("alice", { ruling: "Uphold" }), /cannot rule/);
  assert.throws(() => rule("bob", { ruling: "Uphold" }), /administrator/);
  const late = disputed({ expiresAt: at(-1) });
  assert.throws(
    () =>
      buildPlan("carol", view(late), [], {
        action: "rule",
        target: "disputed",
        values: { ruling: "Uphold" },
      }),
    /ruling period has ended/,
  );
  const unseen = { ...snapshot, contracts: [admins, disputes, target] };
  assert.throws(
    () =>
      buildPlan("carol", unseen, [], {
        action: "rule",
        target: "disputed",
        values: { ruling: "Uphold" },
      }),
    /bond is not visible/,
  );
});

test("factory market rulings present the factory's roles and exclude its admins", () => {
  const ref = {
    operator: d.operator,
    namespace: d.namespace,
    factoryId: "club",
  };
  const factory = c("OutcomiaMarketFactory", "factory-cid", {
    operator: d.operator,
    vault: d.vault,
    protocolName: d.namespace,
    ref,
    admins: ["dave"],
    policy: { tag: "AdminsOnly", value: ["dave"] },
    assets: [],
    nextNumber: "2",
    nextPolicyNumber: "1",
  });
  const target = disputed({}, { key: { ...key, scope: ref } });
  const withDave = {
    ...admins,
    data: { ...admins.data, admins: ["operator", "carol", "dave"] },
  };
  const scoped = {
    ...snapshot,
    contracts: [withDave, disputes, escrow, factory, target],
  };
  const p = buildPlan("carol", scoped, [], {
    action: "rule",
    target: "disputed",
    values: { ruling: "RuleInvalid" },
  });
  assert.equal(args(p).scopeRoles, "factory-cid");
  assert.throws(
    () =>
      buildPlan("dave", scoped, [], {
        action: "rule",
        target: "disputed",
        values: { ruling: "Uphold" },
      }),
    /issuing factory/,
  );
});

test("after the extension any party to the dispute expires it", () => {
  const late = disputed({ ruleBy: at(-2 * hour), expiresAt: at(-1) });
  const p = buildPlan("bob", view(late), [], {
    action: "expireDispute",
    target: "disputed",
  });
  assert.equal(p.command.ExerciseCommand.choice, "DisputedProposal_Expire");
  assert.deepEqual(args(p), { actor: "bob" });
  // The forfeit checks the bond's holding, which only the registry context
  // can disclose; the choice itself takes no extraArgs.
  assert.equal(p.context, true);
  assert.equal(p.disclosureOnly, true);
  assert.ok(p.dependencies.includes("escrow"));
  assert.throws(
    () =>
      buildPlan("carol", view(late), [], {
        action: "expireDispute",
        target: "disputed",
      }),
    /party to this dispute/,
  );
  assert.throws(
    () =>
      buildPlan("bob", view(disputed()), [], {
        action: "expireDispute",
        target: "disputed",
      }),
    /not ended/,
  );
});

test("only the beneficiary claims a forfeited bond", () => {
  const forfeit = c("BondForfeit", "forfeit", {
    operator: d.operator,
    vault: d.vault,
    protocolName: d.namespace,
    beneficiary: "treasury",
    instrument: past.collateral,
    factory: "factory",
    amount: "1.0",
    cash: "bond-cash",
    purpose: "dispute",
  });
  const p = buildPlan("treasury", snapshot, [forfeit], {
    action: "claimBond",
    target: "forfeit",
  });
  assert.equal(p.command.ExerciseCommand.choice, "BondForfeit_Claim");
  assert.equal(p.context, true);
  assert.deepEqual(p.instrument, past.collateral);
  assert.throws(
    () =>
      buildPlan("bob", snapshot, [forfeit], {
        action: "claimBond",
        target: "forfeit",
      }),
    /another wallet/,
  );
});

test("the operator updates windows in days, the bond and the treasury", () => {
  const p = buildPlan("operator", view(), [], {
    action: "updateDisputes",
    target: "disputes",
    values: {
      publicWindowDays: "3",
      factoryWindowDays: String(900 / 86400),
      bondUnits: "2",
      treasury: "fees::1220abcd",
    },
  });
  assert.equal(p.command.ExerciseCommand.choice, "DisputeSettings_Update");
  assert.deepEqual(args(p).replacement, {
    ...disputes.data,
    publicWindowSeconds: "259200",
    factoryWindowSeconds: "900",
    bondUnits: "2",
    treasury: "fees::1220abcd",
  });
  const bad = (values) =>
    assert.throws(() =>
      buildPlan("operator", view(), [], {
        action: "updateDisputes",
        target: "disputes",
        values: {
          publicWindowDays: "3",
          factoryWindowDays: "5",
          bondUnits: "1",
          treasury: "fees::1220abcd",
          ...values,
        },
      }),
    );
  bad({ publicWindowDays: "0.01" });
  bad({ factoryWindowDays: "31" });
  bad({ bondUnits: "0" });
  bad({ bondUnits: "1.5" });
  bad({ treasury: "vault" });
  bad({ treasury: "not a party" });
  assert.throws(
    () =>
      buildPlan("alice", view(), [], {
        action: "updateDisputes",
        target: "disputes",
        values: {
          publicWindowDays: "3",
          factoryWindowDays: "5",
          bondUnits: "1",
          treasury: "fees::1",
        },
      }),
    /Operator/,
  );
});

test("a dispute's outcome replaces the proposed one and decodes with its market", () => {
  const final = (dispute) =>
    c("FinalResolution", "final", {
      proposal: proposalData(),
      finalizedAt: at(0),
      dispute,
    });
  assert.equal(resultOutcome(final(null)), "YesWins");
  assert.equal(
    resultOutcome(
      final({
        disputer: "bob",
        openedAt: at(-hour),
        ruledBy: "carol",
        ruling: { tag: "Overturn", value: "NoWins" },
        outcome: "NoWins",
        bondRefunded: true,
        clubPenaltyDue: false,
      }),
    ),
    "NoWins",
  );
  assert.equal(resultOutcome(disputed()), "YesWins");
  const decoded = decodeContracts(
    [event(disputed()), event(disputes), event(escrow)],
    d,
  );
  assert.deepEqual(
    decoded.map((x) => x.kind),
    ["DisputedProposal", "DisputeSettings", "BondEscrow"],
  );
  assert.ok(sameMarket(decoded[0], marketKey({ key })));
  assert.throws(() =>
    decodeContracts(
      [event(final({ disputer: "bob", outcome: "Maybe", openedAt: at(0) }))],
      d,
    ),
  );
  assert.throws(() => disputeRuling("Overturn", "Invalid"));
  assert.throws(() => disputeRuling("Upheld"));
});

test("the registry context serves dispute actions", async () => {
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
  for (const action of ["dispute", "rule", "expireDispute", "claimBond"]) {
    const value = await registryContext(
      env,
      {
        party: "bob",
        action,
        instrument: past.collateral,
        contractIds: ["disputed"],
        command: {
          ExerciseCommand: {
            templateId: `${d.packageId}:Outcomia.Resolution:DisputedProposal`,
            contractId: "disputed",
            choice: "x",
            choiceArgument: {},
          },
        },
      },
      async () =>
        new Response(
          JSON.stringify({
            party: "bob",
            network: d.network,
            instrument: past.collateral,
            extraArgs: {},
            disclosedContracts: [],
          }),
        ),
    );
    assert.equal(value.party, "bob");
  }
});
