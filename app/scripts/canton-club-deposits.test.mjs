// Club security deposits: decoding the rule, the club's escrow and the
// ClubDeposit contract; top-ups, withdrawals above the minimum, opening a
// deposit for an older club, the refund on closing, the public minimum and
// the market gate, and the deposit rule in the club rules form.
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildPlan, clubRules } from "../lib/canton/commands.ts";
import {
  clubDeposit,
  decodeContracts,
  depositMinimum,
  depositRule,
  depositShort,
  publicKinds,
} from "../lib/canton/model.ts";
import { registryContext } from "../lib/canton/server.ts";
import {
  d as base,
  instrument,
  terms,
  c,
  policy,
  balance,
  admission,
  roots,
  event,
} from "./fixtures/canton.mjs";

const d = { ...base, factoryPackageId: "f".repeat(64) };
const owner = "owner::1",
  bob = "bob::2";
const clubRef = {
  operator: d.operator,
  namespace: d.namespace,
  policyId: "club/1",
};
const factoryRef = {
  operator: d.operator,
  namespace: d.namespace,
  factoryId: "club-1",
};
const rule = { instrument, privateMinimum: "100", publicMinimum: "200" };
const rules = {
  publicMemberCap: "256",
  privateMemberCap: "256",
  maxOwnedClubs: "2",
  maxClubAdmins: "5",
  clubShareBps: "0",
  deposit: rule,
};
const registry = c("ClubRegistry", "registry", {
  operator: d.operator,
  vault: d.vault,
  protocolName: d.namespace,
  assets: [{ instrument, admission: "admission" }],
  nextClub: "2",
  rules,
  owned: [[owner, "1"]],
  creators: [],
});
const escrow = c("ClubDeposit", "escrow", {
  operator: d.operator,
  vault: d.vault,
  protocolName: d.namespace,
  club: clubRef,
  instrument,
  factory: "factory",
  amount: "150",
  cash: "deposit-cash",
});
/** A private club holding 150 against a private minimum of 100. */
const club = c("Club", "club", {
  operator: d.operator,
  owner,
  name: "Chess club",
  admins: [owner],
  members: [owner, bob],
  invitations: [],
  pendingOwner: null,
  marketPolicy: "AdminsOnly",
  ref: clubRef,
  factoryRef,
  createdAt: "2026-01-01T00:00:00Z",
  kind: "PrivateClub",
  memberCap: "256",
  adminCap: "5",
  listing: null,
  requests: [],
  creatorTrack: "Official",
  depositRule: rule,
  deposit: { escrow: "escrow", amount: "150" },
});
const factory = c("OutcomiaMarketFactory", "club-factory", {
  operator: d.operator,
  vault: d.vault,
  protocolName: d.namespace,
  ref: factoryRef,
  admins: [owner],
  policy: { tag: "ByPolicy", value: clubRef },
  assets: [{ instrument, admission: "admission" }],
  nextNumber: "2",
  nextPolicyNumber: "1",
  live: [],
});
const account = {
  ...balance,
  data: { ...balance.data, owner, available: "500" },
};
const snapshot = {
  deployment: d,
  contracts: [policy, registry, factory, escrow, admission, ...roots],
  quotes: [],
};
/** The snapshot with these contracts replacing (by ID) or joining it. */
const withContracts = (...extra) => ({
  ...snapshot,
  contracts: [
    ...snapshot.contracts.filter((x) => !extra.some((e) => e.id === x.id)),
    ...extra,
  ],
});
const withClub = (data) => ({ ...club, data: { ...club.data, ...data } });
const plan = (party, action, values, options = {}) =>
  buildPlan(
    party,
    options.catalog ?? snapshot,
    options.owned ?? [options.club ?? club, account],
    { action, target: options.target ?? "club", values },
  );
const args = (p) => p.command.ExerciseCommand.choiceArgument;
const choice = (p) => p.command.ExerciseCommand.choice;
const root = (p) => p.command.ExerciseCommand.contractId;

test("deposit contracts, rules and club escrows decode; bad rules are rejected", () => {
  assert.ok(publicKinds.includes("ClubDeposit"));
  const decoded = decodeContracts(
    [event(registry), event(escrow), event(club)],
    d,
  );
  assert.deepEqual(
    decoded.map((x) => x.kind),
    ["ClubRegistry", "ClubDeposit", "Club"],
  );
  const decodedClub = decoded[2];
  assert.deepEqual(clubDeposit(decodedClub), {
    escrow: "escrow",
    amount: "150",
  });
  assert.equal(depositMinimum(decodedClub), "100");
  assert.equal(depositMinimum(withClub({ kind: "PublicClub" })), "200");
  assert.equal(depositRule(null), null);
  // Clubs from before the rule decode without either field.
  const older = withClub({ depositRule: null, deposit: null });
  assert.equal(decodeContracts([event(older)], d).length, 1);
  assert.equal(depositMinimum(older), null);
  assert.equal(depositShort(older), false);
  for (const bad of [
    { ...rule, privateMinimum: "0" },
    { ...rule, privateMinimum: "201" },
    { ...rule, instrument: { admin: "issuer", id: "" } },
  ]) {
    assert.throws(() =>
      decodeContracts([event(withClub({ depositRule: bad }))], d),
    );
    assert.throws(() =>
      decodeContracts(
        [
          event({
            ...registry,
            data: { ...registry.data, rules: { ...rules, deposit: bad } },
          }),
        ],
        d,
      ),
    );
  }
  assert.throws(() =>
    decodeContracts(
      [event({ ...escrow, data: { ...escrow.data, amount: "-1" } })],
      d,
    ),
  );
});

test("a club below its type's minimum is short and cannot create markets", () => {
  assert.equal(depositShort(club), false);
  // Exactly the minimum is enough.
  assert.equal(
    depositShort(withClub({ deposit: { escrow: "escrow", amount: "100" } })),
    false,
  );
  const short = withClub({
    deposit: { escrow: "escrow", amount: "99.9999999999" },
  });
  assert.equal(depositShort(short), true);
  // A public club needs the public minimum.
  assert.equal(depositShort(withClub({ kind: "PublicClub" })), true);
  // A rule without an opened deposit counts as zero.
  assert.equal(depositShort(withClub({ deposit: null })), true);
  const standard = {
    question: terms.question,
    outcomes: ["YES", "NO"],
    outcomeCriteria: [terms.rules.yesCriteria, terms.rules.noCriteria],
    invalidCriteria: terms.rules.invalidCriteria,
    evidenceRequirements: terms.rules.evidenceRequirements,
    rulesUri: terms.rules.documentUri,
    rulesHash: terms.rules.documentSha256,
    collateral: instrument,
    closeAt: terms.closeAt,
    earliestResolutionAt: null,
    resolutionDelaySeconds: "3600",
    priceTick: "0.01",
    quantityLot: "1",
  };
  const create = (which) =>
    plan(
      owner,
      "factoryCreate",
      { terms: standard, access: "club" },
      {
        target: "club-factory",
        club: which,
      },
    );
  assert.equal(choice(create(club)), "MarketFactory_Create");
  assert.throws(() => create(short), /top it up to create markets/);
});

test("the owner tops up from their account in the deposit token", () => {
  const p = plan(owner, "clubTopUpDeposit", { amount: "50" });
  assert.equal(choice(p), "Club_TopUpDeposit");
  assert.equal(root(p), "club");
  assert.deepEqual(args(p), { balance: "balance", amount: "50" });
  assert.equal(p.context, true);
  assert.deepEqual(p.instrument, instrument);
  assert.ok(p.dependencies.includes("escrow"));
  assert.throws(
    () => plan(bob, "clubTopUpDeposit", { amount: "50" }),
    /club owner/,
  );
  assert.throws(
    () => plan(owner, "clubTopUpDeposit", { amount: "0" }),
    /positive/,
  );
  assert.throws(
    () => plan(owner, "clubTopUpDeposit", { amount: "500.1" }),
    /available/,
  );
  // The total must reach the club type's minimum.
  const empty = withClub({ deposit: { escrow: "escrow", amount: "0" } });
  const emptyEscrow = {
    ...escrow,
    data: { ...escrow.data, amount: "0", cash: null, factory: null },
  };
  const fresh = { catalog: withContracts(emptyEscrow), club: empty };
  assert.throws(
    () => plan(owner, "clubTopUpDeposit", { amount: "99" }, fresh),
    /minimum of 100/,
  );
  assert.equal(
    args(plan(owner, "clubTopUpDeposit", { amount: "100" }, fresh)).amount,
    "100",
  );
  // Once paid in, only an account on the same registry factory pays.
  const elsewhere = {
    ...account,
    data: { ...account.data, factory: "other-factory" },
  };
  assert.throws(
    () =>
      plan(
        owner,
        "clubTopUpDeposit",
        { amount: "50" },
        { owned: [club, elsewhere] },
      ),
    /AssetBalance/,
  );
  assert.equal(
    args(
      plan(
        owner,
        "clubTopUpDeposit",
        { amount: "100" },
        { ...fresh, owned: [empty, elsewhere] },
      ),
    ).balance,
    "balance",
  );
  // Another token's account never pays.
  const otherToken = {
    ...account,
    data: { ...account.data, instrument: { admin: "issuer", id: "EUR" } },
  };
  assert.throws(
    () =>
      plan(
        owner,
        "clubTopUpDeposit",
        { amount: "50" },
        { owned: [club, otherToken] },
      ),
    /AssetBalance/,
  );
  // No deposit yet, or an escrow the catalog doesn't show.
  assert.throws(
    () =>
      plan(
        owner,
        "clubTopUpDeposit",
        { amount: "50" },
        { club: withClub({ deposit: null }) },
      ),
    /Open the club's deposit/,
  );
  assert.throws(
    () =>
      plan(
        owner,
        "clubTopUpDeposit",
        { amount: "50" },
        {
          catalog: {
            ...snapshot,
            contracts: snapshot.contracts.filter((x) => x.id !== "escrow"),
          },
        },
      ),
    /stale/,
  );
});

test("the owner withdraws above the minimum once no club market is live", () => {
  const p = plan(owner, "clubWithdrawDeposit", { amount: "50" });
  assert.equal(choice(p), "Club_WithdrawDeposit");
  assert.deepEqual(args(p), { factory: "club-factory", amount: "50" });
  assert.equal(p.context, true);
  assert.deepEqual(p.instrument, instrument);
  assert.ok(
    p.dependencies.includes("escrow") &&
      p.dependencies.includes("club-factory"),
  );
  assert.throws(
    () => plan(owner, "clubWithdrawDeposit", { amount: "50.0000000001" }),
    /at most 50/,
  );
  assert.throws(
    () => plan(bob, "clubWithdrawDeposit", { amount: "10" }),
    /club owner/,
  );
  // A public club keeps the public minimum: nothing above it here.
  assert.throws(
    () =>
      plan(
        owner,
        "clubWithdrawDeposit",
        { amount: "1" },
        { club: withClub({ kind: "PublicClub" }) },
      ),
    /at most 0/,
  );
  const live = { ...factory, data: { ...factory.data, live: ["1"] } };
  assert.throws(
    () =>
      plan(
        owner,
        "clubWithdrawDeposit",
        { amount: "10" },
        { catalog: withContracts(live) },
      ),
    /Settle every club market/,
  );
});

test("owners of older clubs open their deposit through the registry", () => {
  const older = withClub({ depositRule: null, deposit: null });
  const p = plan(owner, "clubOpenDeposit", {}, { club: older });
  assert.equal(choice(p), "ClubRegistry_OpenDeposit");
  assert.equal(root(p), "registry");
  assert.deepEqual(args(p), { owner, club: "club" });
  assert.throws(
    () => plan(bob, "clubOpenDeposit", {}, { club: older }),
    /club owner/,
  );
  assert.throws(
    () => plan(owner, "clubOpenDeposit", {}),
    /already has a deposit/,
  );
  const unset = {
    ...registry,
    data: { ...registry.data, rules: { ...rules, deposit: null } },
  };
  assert.throws(
    () =>
      plan(
        owner,
        "clubOpenDeposit",
        {},
        { club: older, catalog: withContracts(unset) },
      ),
    /not set up yet/,
  );
});

test("closing refunds a funded deposit with registry context", () => {
  const p = plan(owner, "clubClose");
  assert.equal(choice(p), "ClubRegistry_CloseClub");
  assert.equal(root(p), "registry");
  // The context service fills extraArgs for the refund transfer.
  assert.deepEqual(args(p), { owner, club: "club", factory: "club-factory" });
  assert.equal(p.context, true);
  assert.deepEqual(p.instrument, instrument);
  assert.ok(p.dependencies.includes("escrow"));
  // A zero deposit moves nothing: empty extra arguments, escrow disclosed.
  const empty = withClub({ deposit: { escrow: "escrow", amount: "0" } });
  const zero = plan(
    owner,
    "clubClose",
    {},
    {
      club: empty,
      catalog: withContracts({
        ...escrow,
        data: { ...escrow.data, amount: "0", cash: null },
      }),
    },
  );
  assert.equal(zero.context, false);
  assert.deepEqual(args(zero).extraArgs, {
    context: { values: {} },
    meta: { values: {} },
  });
  assert.ok(zero.dependencies.includes("escrow"));
});

test("a club becomes public only at the public minimum; nothing is refunded going private", () => {
  assert.throws(
    () => plan(owner, "clubSetKind", { kind: "PublicClub" }),
    /public minimum of 200/,
  );
  const funded = withClub({ deposit: { escrow: "escrow", amount: "200" } });
  assert.deepEqual(
    args(plan(owner, "clubSetKind", { kind: "PublicClub" }, { club: funded })),
    {
      registry: "registry",
      replacementKind: "PublicClub",
    },
  );
  // Without a rule, any deposit (or none) switches.
  assert.equal(
    choice(
      plan(
        owner,
        "clubSetKind",
        { kind: "PublicClub" },
        {
          club: withClub({ depositRule: null, deposit: null }),
        },
      ),
    ),
    "Club_SetKind",
  );
  const p = plan(
    owner,
    "clubSetKind",
    { kind: "PrivateClub" },
    {
      club: withClub({ kind: "PublicClub" }),
    },
  );
  assert.equal(p.context, false);
});

test("club rules carry a deposit rule whose token is fixed once set", () => {
  const form = {
    publicMemberCap: "256",
    privateMemberCap: "256",
    maxOwnedClubs: "2",
    maxClubAdmins: "5",
  };
  const unset = {
    ...registry,
    data: { ...registry.data, rules: { ...rules, deposit: null } },
  };
  // No minimums: no rule, while none is set.
  assert.equal(clubRules(form, unset).deposit, null);
  assert.deepEqual(
    clubRules(
      {
        ...form,
        depositAsset: "0",
        depositPrivateMinimum: "100",
        depositPublicMinimum: "100",
      },
      unset,
    ).deposit,
    { instrument, privateMinimum: "100", publicMinimum: "100" },
  );
  for (const [low, high] of [
    ["0", "200"],
    ["201", "200"],
    ["100", ""],
  ])
    assert.throws(
      () =>
        clubRules(
          { ...form, depositPrivateMinimum: low, depositPublicMinimum: high },
          unset,
        ),
      /deposit minimums/,
    );
  assert.throws(
    () =>
      clubRules(
        {
          ...form,
          depositAsset: "3",
          depositPrivateMinimum: "1",
          depositPublicMinimum: "2",
        },
        unset,
      ),
    /admitted deposit token/,
  );
  // Once set: the token stays and the rule can't be removed.
  assert.throws(() => clubRules(form, registry), /can't be removed/);
  const p = buildPlan(d.operator, snapshot, [], {
    action: "setClubRules",
    target: "registry",
    values: {
      ...form,
      depositPrivateMinimum: "50",
      depositPublicMinimum: "300",
    },
  });
  assert.equal(choice(p), "ClubRegistry_SetRules");
  assert.deepEqual(args(p).replacementRules.deposit, {
    instrument,
    privateMinimum: "50",
    publicMinimum: "300",
  });
  // Applying rules sends the registry's rule, deposit included.
  const applied = buildPlan(d.operator, snapshot, [club], {
    action: "clubApplyRules",
    target: "club",
  });
  assert.deepEqual(args(applied).rules.deposit, rule);
});

test("registry context is served for deposit top-ups, withdrawals and closing", async () => {
  const env = {
    CANTON_PACKAGE_ID: d.packageId,
    CANTON_OPERATOR_PARTY: d.operator,
    CANTON_VAULT_PARTY: d.vault,
    CANTON_PROTOCOL_NAME: d.namespace,
    CANTON_SYNCHRONIZER_ID: d.synchronizerId,
    CANTON_JSON_API_URL: "https://ledger.example",
    CANTON_CATALOG_TOKEN: "test-token",
    NEXT_PUBLIC_CANTON_NETWORK_ID: d.network,
    CANTON_TRADING_ENABLED: "true",
    CANTON_REGISTRY_CONTEXT_URL: "https://registry.example/context",
  };
  const answer = {
    party: owner,
    network: d.network,
    instrument,
    extraArgs: { context: { values: {} }, meta: { values: {} } },
    disclosedContracts: [],
  };
  for (const [action, values] of [
    ["clubTopUpDeposit", { amount: "50" }],
    ["clubWithdrawDeposit", { amount: "50" }],
    ["clubClose", {}],
  ]) {
    const p = plan(owner, action, values);
    const sent = [];
    const out = await registryContext(
      env,
      {
        party: owner,
        action,
        instrument: p.instrument,
        contractIds: p.dependencies,
        command: p.command,
      },
      async (url, init) => {
        sent.push(JSON.parse(init.body));
        return Response.json(answer);
      },
    );
    assert.equal(out.party, owner);
    assert.equal(sent[0].action, action);
  }
  // Opening a deposit moves no tokens and gets no context.
  await assert.rejects(() =>
    registryContext(
      env,
      {
        party: owner,
        action: "clubOpenDeposit",
        instrument,
        contractIds: [],
        command: plan(
          owner,
          "clubOpenDeposit",
          {},
          {
            club: withClub({ depositRule: null, deposit: null }),
          },
        ).command,
      },
      async () => Response.json(answer),
    ),
  );
});
