// Direct challenges on Canton: a stake on one side of a public binary market
// that only the invited party can take, outside the order book and with no fee.
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildPlan } from "../lib/canton/commands.ts";
import {
  challengeQuote,
  challengeSides,
  decodeContracts,
  publicKinds,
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
  disputes,
  snapshot,
  event,
} from "./fixtures/canton.mjs";

const bob = "bob::1",
  carol = "carol::2";
const reserve = c("MarketReserve", "reserve", {
  key,
  vault: d.vault,
  creator: "alice",
  terms,
  factory: "factory",
  assetDecimals: "6",
  completeSets: "0",
  cash: null,
});
const publicMarket = (extra = {}) =>
  c("BinaryMarket", "market", {
    ...market.data,
    access: null,
    factory: null,
    ...extra,
  });
// Alice challenges Bob: YES at 0.6 × 3, a stake of 1.8.
const challenge = (extra = {}) =>
  c("Challenge", "challenge", {
    key,
    vault: d.vault,
    challenger: "alice",
    invitee: bob,
    instrument: terms.collateral,
    factory: "factory",
    outcome: "Yes",
    price: "0.6",
    quantity: "3",
    stake: "1.8",
    cash: "escrow",
    closeAt: terms.closeAt,
    createdAt: "2026-01-01T00:00:00Z",
    ...extra,
  });
const account = (owner, available = "5") => ({
  ...balance,
  id: `${owner}-balance`,
  data: { ...balance.data, owner, available },
});
const view = (...contracts) => ({
  ...snapshot,
  contracts: [policy, disputes, ...contracts],
});
const plan = (party, contracts, owned, intent) =>
  buildPlan(party, view(...contracts), owned, intent);
const command = (p) => p.command.ExerciseCommand;
const create = (
  values,
  contracts = [publicMarket(), reserve],
  party = "alice",
) =>
  plan(party, contracts, [account(party)], {
    action: "challenge",
    target: "reserve",
    values: {
      invitee: bob,
      outcome: "Yes",
      price: "0.6",
      quantity: "3",
      ...values,
    },
  });

test("challenges decode, and their sides add up to one unit per contract", () => {
  const [row] = decodeContracts([event(challenge())], d);
  assert.equal(row.kind, "Challenge");
  assert.deepEqual(challengeSides(row, "alice"), {
    sent: true,
    other: bob,
    outcome: "Yes",
    mine: "1.8",
    theirs: "1.2",
    payout: "3",
  });
  assert.deepEqual(challengeSides(row, bob), {
    sent: false,
    other: "alice",
    outcome: "No",
    mine: "1.2",
    theirs: "1.8",
    payout: "3",
  });
  for (const bad of [
    { stake: "1.9" },
    { invitee: "alice" },
    { outcome: "Maybe" },
  ])
    assert.throws(
      () => decodeContracts([event(challenge(bad))], d),
      /Invalid challenge/,
    );
  assert.deepEqual(challengeQuote("0.6", "3", "0.01", "1", "6"), {
    mine: "1.8",
    theirs: "1.2",
    payout: "3",
  });
  assert.throws(() => challengeQuote("0.605", "3", "0.01", "1", "6"));
});

test("creating binds the challenger, the invitee and the exact terms", () => {
  const p = create({ outcome: "No", price: "0.35" });
  assert.equal(command(p).templateId, reserve.templateId);
  assert.equal(command(p).contractId, "reserve");
  assert.equal(command(p).choice, "MarketReserve_CreateChallenge");
  assert.deepEqual(command(p).choiceArgument, {
    challenger: "alice",
    invitee: bob,
    market: "market",
    balance: "alice-balance",
    outcome: "No",
    price: "0.35",
    quantity: "3",
  });
  assert.equal(p.context, true);
  assert.ok(p.dependencies.includes("market"));
});

test("creating follows the market's rules and the challenger's balance", () => {
  for (const [values, message] of [
    [{ invitee: "bob" }, /valid Canton party/],
    [{ invitee: "" }, /valid Canton party/],
    [{ price: "0.605" }, /increments/],
    [{ price: "1" }, /increments/],
    [{ quantity: "0" }, /contract lot/],
    [{ price: "0.99", quantity: "6" }, /Deposit enough/],
  ])
    assert.throws(() => create(values), message);
  // Not yourself, and not the vault.
  assert.throws(
    () => create({ invitee: "alice::1" }, undefined, "alice::1"),
    /Invite another wallet/,
  );
  assert.throws(
    () =>
      buildPlan(
        "alice",
        {
          ...view(publicMarket(), reserve),
          deployment: { ...d, vault: "vault::9" },
        },
        [account("alice")],
        {
          action: "challenge",
          target: "reserve",
          values: { invitee: "vault::9", price: "0.6", quantity: "1" },
        },
      ),
    /Invite another wallet/,
  );
  // Public protocol-root markets only, open and before the close time.
  for (const extra of [
    { access: { operator: d.operator, namespace: d.namespace, policyId: "x" } },
    {
      factory: { operator: d.operator, namespace: d.namespace, factoryId: "x" },
    },
  ])
    assert.throws(
      () => create({}, [publicMarket(extra), reserve]),
      /public markets|Market/,
    );
  assert.throws(
    () => create({}, [publicMarket({ status: "Closed" }), reserve]),
    /not open/,
  );
  // The whole balance is fine: 0.5 × 10 = 5.
  assert.equal(
    command(create({ price: "0.5", quantity: "10" })).choiceArgument.quantity,
    "10",
  );
});

test("only the invitee accepts, paying the rest of one unit per contract", () => {
  const accept = (
    party,
    available = "5",
    contracts = [publicMarket(), reserve],
  ) =>
    plan(party, contracts, [challenge(), account(party, available)], {
      action: "acceptChallenge",
      target: "challenge",
    });
  const p = accept(bob);
  assert.equal(command(p).choice, "Challenge_Accept");
  assert.equal(command(p).contractId, "challenge");
  assert.deepEqual(command(p).choiceArgument, {
    market: "market",
    reserve: "reserve",
    balance: `${bob}-balance`,
  });
  assert.equal(p.context, true);
  // Bob needs 1.2; the challenger and others cannot accept.
  assert.ok(accept(bob, "1.2"));
  assert.throws(() => accept(bob, "1.1"), /Deposit enough/);
  for (const party of ["alice", carol, d.operator])
    assert.throws(() => accept(party), /Only the invited wallet/);
  assert.throws(
    () => accept(bob, "5", [publicMarket({ status: "Closed" }), reserve]),
    /not open/,
  );
});

test("only the challenger takes it back, into their own account", () => {
  const cancel = (party) =>
    plan(party, [publicMarket(), reserve], [challenge(), account(party)], {
      action: "cancelChallenge",
      target: "challenge",
    });
  const p = cancel("alice");
  assert.equal(command(p).choice, "Challenge_Cancel");
  assert.deepEqual(command(p).choiceArgument, { balance: "alice-balance" });
  assert.equal(p.context, true);
  for (const party of [bob, d.operator])
    assert.throws(() => cancel(party), /Only the challenger/);
});

test("the operator returns the stake once trading stops", () => {
  const expire = (party, contracts, extra = {}) =>
    plan(party, contracts, [challenge(extra), account("alice")], {
      action: "expireChallenge",
      target: "challenge",
    });
  // An open market before the close time still trades.
  assert.throws(
    () => expire(d.operator, [publicMarket(), reserve]),
    /trades until its close time/,
  );
  assert.throws(
    () => expire("alice", [publicMarket({ status: "Closed" }), reserve]),
    /Operator wallet required/,
  );
  // A closed market, or its proposal, is the proof before the close time.
  const closed = expire(d.operator, [publicMarket({ status: "Closed" })]);
  assert.equal(command(closed).choice, "Challenge_Expire");
  assert.deepEqual(command(closed).choiceArgument, {
    balance: "alice-balance",
    stopped: { tag: "StopMarket", value: "market" },
  });
  assert.equal(closed.context, true);
  const proposal = c("ResolutionProposal", "proposal", {
    key,
    creator: "alice",
    terms,
    outcome: "YesWins",
  });
  assert.deepEqual(command(expire(d.operator, [proposal])).choiceArgument, {
    balance: "alice-balance",
    stopped: { tag: "StopProposal", value: "proposal" },
  });
  // Two records of one market are stale.
  assert.throws(
    () => expire(d.operator, [publicMarket({ status: "Closed" }), proposal]),
    /stale/,
  );
  // After the close time no proof is needed.
  const late = expire(d.operator, [publicMarket(), reserve], {
    closeAt: "2020-01-01T00:00:00Z",
  });
  assert.equal(command(late).choiceArgument.stopped, null);
});

test("the registry context serves challenge actions", async () => {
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
  for (const action of [
    "challenge",
    "acceptChallenge",
    "cancelChallenge",
    "expireChallenge",
  ]) {
    const value = await registryContext(
      env,
      {
        party: bob,
        action,
        instrument: terms.collateral,
        contractIds: ["challenge"],
        command: {
          ExerciseCommand: {
            templateId: challenge().templateId,
            contractId: "challenge",
            choice: "x",
            choiceArgument: {},
          },
        },
      },
      async () =>
        new Response(
          JSON.stringify({
            party: bob,
            network: d.network,
            instrument: terms.collateral,
            extraArgs: {},
            disclosedContracts: [],
          }),
        ),
    );
    assert.equal(value.party, bob);
  }
});

test("challenge receipts match the selected package and carry exact private terms", () => {
  const closed = (extra = {}) => c("ChallengeResult", "receipt", {
    key,
    vault: d.vault,
    challenger: "alice",
    invitee: bob,
    challengeId: "challenge",
    outcome: "Yes",
    price: "0.6",
    quantity: "3",
    stake: "1.8",
    disposition: "Accepted",
    createdAt: "2026-01-01T00:00:00Z",
    closedAt: "2026-01-01T00:01:00Z",
    ...extra,
  });
  const deployment = { ...d, challengeHistory: true };
  assert.equal(publicKinds.includes("ChallengeResult"), false);
  assert.deepEqual(decodeContracts([event(closed())], d), []);
  assert.deepEqual(
    decodeContracts([event(closed({ vault: "another-vault" }))], deployment),
    [],
  );
  for (const result of ["Accepted", "Withdrawn", "Expired"]) {
    const [row] = decodeContracts([event(closed({ disposition: result }))], deployment);
    assert.equal(row.kind, "ChallengeResult");
    assert.equal(row.data.disposition, result);
    assert.equal(challengeSides(row, bob).mine, "1.2");
  }
  for (const bad of [
    { stake: "0" },
    { disposition: "Open" },
    { closedAt: "2025-01-01T00:00:00Z" },
    { challengeId: "invalid id" },
  ]) {
    assert.throws(
      () => decodeContracts([event(closed(bad))], deployment),
      /Invalid (challenge|contract ID)/,
    );
  }
});
