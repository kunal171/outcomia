// Stranded Canton markets: 60 days after the resolution time with no
// proposal, a protocol admin with no role in the market voids it as Invalid.
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildPlan } from "../lib/canton/commands.ts";
import {
  decodeContracts,
  resultOutcome,
  finalMultiResult,
  strandedAt,
  voided,
} from "../lib/canton/model.ts";
import {
  d as base,
  instrument,
  key as rootKey,
  terms as binaryTerms,
  c,
  policy,
  admission,
  roots,
  disputes,
  event,
} from "./fixtures/canton.mjs";

const d = { ...base, factoryPackageId: "f".repeat(64) };
const day = 24 * 3600 * 1000;
const at = (offset) => new Date(Date.now() + offset).toISOString();
const ref = {
  operator: d.operator,
  namespace: d.namespace,
  factoryId: "public",
};
// Alice creates; Dave is a factory and protocol admin; Carol is a protocol
// admin outside the factory; Frank is the fallback resolver; Erin is a wallet.
const factory = c("OutcomiaMarketFactory", "factory-cid", {
  operator: d.operator,
  vault: d.vault,
  protocolName: d.namespace,
  ref,
  admins: ["alice", "dave"],
  policy: { tag: "AdminsOnly", value: ["alice"] },
  assets: [{ instrument, admission: "admission" }],
  nextNumber: "4",
  nextPolicyNumber: "1",
});
const admins = {
  ...policy,
  data: {
    ...policy.data,
    admins: [d.operator, "alice", "carol", "dave", "frank"],
  },
};
const binary = (terms = {}, extra = {}) =>
  c("BinaryMarket", "market", {
    ...rootKey,
    creator: "alice",
    terms: { ...binaryTerms, closeAt: "2020-01-01T00:00:00Z", ...terms },
    status: "Closed",
    createdAt: "2019-01-01T00:00:00Z",
    openedAt: "2019-01-01T00:00:00Z",
    factory: null,
    ...extra,
  });
const multiKey = { ...rootKey, marketId: "3", scope: ref };
const multiTerms = {
  question: "Which team wins the final?",
  collateral: instrument,
  outcomes: ["Red", "Blue", "Green", "Gold"],
  outcomeCriteria: ["Red wins", "Blue wins", "Green wins", "Gold wins"],
  invalidCriteria: "No evidence",
  evidenceRequirements: "Official records",
  documentUri: "https://example.com/rules",
  documentSha256: "a".repeat(64),
  closeAt: "2020-01-01T00:00:00Z",
  earliestResolutionAt: null,
  resolutionDelaySeconds: "3600",
  priceTick: "0.01",
  quantityLot: "1",
};
const multi = (terms = {}) =>
  c("MultiMarket", "mmarket", {
    key: multiKey,
    creator: "alice",
    terms: { ...multiTerms, ...terms },
    createdAt: "2019-01-01T00:00:00Z",
    openedAt: "2019-01-01T00:00:00Z",
    status: "Open",
    closeReason: null,
    access: null,
  });
const view = (...extra) => ({
  deployment: d,
  contracts: [admins, factory, admission, ...roots, disputes, ...extra],
  quotes: [],
});
const plan = (party, action, target, contracts) =>
  buildPlan(party, contracts, [], { action, target, values: {} });
const args = (p) => p.command.ExerciseCommand.choiceArgument;

test("markets can be voided 60 days after their latest resolution time", () => {
  const close = "2027-01-01T00:00:00Z";
  assert.equal(
    new Date(strandedAt({ closeAt: close })).toISOString(),
    "2027-03-02T00:00:00.000Z",
  );
  assert.equal(
    new Date(
      strandedAt({
        closeAt: close,
        earliestResolutionAt: "2027-01-10T00:00:00Z",
      }),
    ).toISOString(),
    "2027-03-11T00:00:00.000Z",
  );
  assert.equal(
    new Date(
      strandedAt({
        closeAt: close,
        earliestResolutionAt: null,
        fallback: { resolver: "frank", availableAt: "2027-01-02T00:00:00Z" },
      }),
    ).toISOString(),
    "2027-03-03T00:00:00.000Z",
  );
});

test("a protocol admin with no role voids a stranded binary market", () => {
  const p = plan("carol", "voidStranded", "market", view(binary()));
  assert.equal(p.command.ExerciseCommand.choice, "Binary_VoidStranded");
  assert.deepEqual(args(p), {
    admin: "carol",
    roles: "policy",
    scopeRoles: null,
  });
  assert.equal(p.context, false);
  assert.deepEqual(p.dependencies.sort(), ["market", "policy"]);
  // The creator, a wallet that is not an admin, and a market voided early.
  assert.throws(
    () => plan("alice", "voidStranded", "market", view(binary())),
    /cannot void this market/,
  );
  assert.throws(
    () => plan("erin", "voidStranded", "market", view(binary())),
    /Active administrator required/,
  );
  assert.throws(
    () =>
      plan(
        "carol",
        "voidStranded",
        "market",
        view(binary({ closeAt: at(-59 * day) })),
      ),
    /cannot be voided yet/,
  );
  // A draft that never opened has nothing to void.
  assert.throws(
    () =>
      plan(
        "carol",
        "voidStranded",
        "market",
        view(binary({}, { openedAt: null, status: "Draft" })),
      ),
    /previously opened/,
  );
});

test("the fallback resolver cannot void and its start counts", () => {
  const fallback = (availableAt) =>
    binary({
      closeAt: at(-61 * day),
      fallback: { resolver: "frank", availableAt, deadlineAt: null },
    });
  assert.throws(
    () =>
      plan("frank", "voidStranded", "market", view(fallback(at(-61 * day)))),
    /cannot void this market/,
  );
  assert.throws(
    () =>
      plan("carol", "voidStranded", "market", view(fallback(at(-59 * day)))),
    /cannot be voided yet/,
  );
  const p = plan(
    "carol",
    "voidStranded",
    "market",
    view(fallback(at(-60 * day - 1000))),
  );
  assert.equal(p.command.ExerciseCommand.choice, "Binary_VoidStranded");
});

test("factory markets are voided by an admin outside the factory", () => {
  const scoped = binary({}, { factory: ref });
  assert.throws(
    () => plan("dave", "voidStranded", "market", view(scoped)),
    /issuing factory cannot void/,
  );
  const p = plan("carol", "voidStranded", "market", view(scoped));
  assert.equal(args(p).scopeRoles, "factory-cid");
  assert.ok(p.dependencies.includes("factory-cid"));
});

test("a protocol admin outside the factory voids a stranded multi market", () => {
  const p = plan("carol", "multiVoidStranded", "mmarket", view(multi()));
  assert.equal(p.command.ExerciseCommand.choice, "Multi_VoidStranded");
  assert.deepEqual(args(p), {
    admin: "carol",
    roles: "policy",
    scopeRoles: "factory-cid",
  });
  assert.ok(p.dependencies.includes("factory-cid"));
  assert.throws(
    () => plan("alice", "multiVoidStranded", "mmarket", view(multi())),
    /cannot void this market/,
  );
  assert.throws(
    () => plan("dave", "multiVoidStranded", "mmarket", view(multi())),
    /issuing factory cannot void/,
  );
  assert.throws(
    () =>
      plan(
        "carol",
        "multiVoidStranded",
        "mmarket",
        view(multi({ earliestResolutionAt: at(-59 * day) })),
      ),
    /cannot be voided yet/,
  );
  // Each action targets its own market type.
  assert.throws(
    () => plan("carol", "voidStranded", "mmarket", view(multi())),
    /does not match/,
  );
  assert.throws(
    () => plan("carol", "multiVoidStranded", "market", view(binary())),
    /does not match/,
  );
});

test("voided finals decode only as Invalid results without a dispute", () => {
  const evidence = {
    summary:
      "Voided: no result was proposed within 60 days of the resolution time",
    documentUri: "https://example.com/rules",
    documentSha256: "a".repeat(64),
  };
  const binaryFinal = (extra = {}, outcome = "Invalid") =>
    c("FinalResolution", "final", {
      proposal: {
        key: { ...rootKey, scope: null },
        creator: "alice",
        terms: binaryTerms,
        marketCreatedAt: "2019-01-01T00:00:00Z",
        openedAt: "2019-01-01T00:00:00Z",
        proposedBy: "carol",
        outcome,
        evidence,
        proposedAt: "2020-03-01T00:00:00Z",
        finalizableAt: "2020-03-01T00:00:00Z",
        revision: "0",
        disputeWindowSeconds: "0",
        disputeEndsAt: "2020-03-01T00:00:00Z",
      },
      finalizedAt: "2020-03-01T00:00:00Z",
      dispute: null,
      voidedBy: "carol",
      ...extra,
    });
  const multiFinal = (result) =>
    c("MultiFinal", "mfinal", {
      proposal: {
        key: multiKey,
        creator: "alice",
        terms: multiTerms,
        marketCreatedAt: "2019-01-01T00:00:00Z",
        openedAt: "2019-01-01T00:00:00Z",
        proposedBy: "carol",
        result,
        winnerIndex: null,
        evidence,
        proposedAt: "2020-03-01T00:00:00Z",
        finalizableAt: "2020-03-01T00:00:00Z",
        revision: "0",
        disputeWindowSeconds: "0",
        disputeEndsAt: "2020-03-01T00:00:00Z",
      },
      finalizedAt: "2020-03-01T00:00:00Z",
      dispute: null,
      voidedBy: "carol",
    });
  const decoded = decodeContracts(
    [
      event(binaryFinal()),
      event(multiFinal({ tag: "InvalidResult", value: {} })),
    ],
    d,
  );
  assert.deepEqual(
    decoded.map((x) => [x.kind, voided(x)]),
    [
      ["FinalResolution", true],
      ["MultiFinal", true],
    ],
  );
  assert.equal(resultOutcome(decoded[0]), "Invalid");
  assert.deepEqual(finalMultiResult(decoded[1]), { winner: null });
  // Proposed results, the old package and unvoided finals are not voids.
  for (const extra of [{ voidedBy: null }, { voidedBy: undefined }])
    assert.equal(
      voided(decodeContracts([event(binaryFinal(extra, "YesWins"))], d)[0]),
      false,
    );
  for (const bad of [
    binaryFinal({}, "YesWins"),
    binaryFinal({ voidedBy: "" }),
    binaryFinal({
      dispute: { disputer: "erin", outcome: "Invalid" },
    }),
    multiFinal({ tag: "Winner", value: "1" }),
  ])
    assert.throws(() => decodeContracts([event(bad)], d));
});
