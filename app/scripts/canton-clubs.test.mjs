// Club commands: roster actions on the Club contract, club market creation
// with the club as creation proof, and club membership as trading proof.
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildPlan } from "../lib/canton/commands.ts";
import {
  creatorGrant,
  decodeContracts,
  liveMarkets,
  trackLabel,
} from "../lib/canton/model.ts";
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
  bob = "bob::2",
  carol = "carol::3",
  // A protocol-root admin in the shared fixture's Protocol contract.
  admin = "alice";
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
const registry = c("ClubRegistry", "registry", {
  operator: d.operator,
  vault: d.vault,
  protocolName: d.namespace,
  assets: [],
  nextClub: "2",
  rules: {
    publicMemberCap: "256",
    privateMemberCap: "256",
    maxOwnedClubs: "2",
    maxClubAdmins: "5",
  },
  // DA.Map encodes as [key, value] pairs.
  owned: [[owner, "2"]],
  creators: [owner, bob, carol].map((wallet) => [
    wallet,
    {
      track: "Official",
      grantedBy: admin,
      grantedAt: "2026-01-01T00:00:00Z",
    },
  ]),
});
const club = c("Club", "club", {
  operator: d.operator,
  owner,
  name: "Chess club",
  admins: [owner],
  members: [owner, bob],
  invitations: [
    { invitee: carol, inviter: owner, expiresAt: "2099-01-01T00:00:00Z" },
  ],
  pendingOwner: null,
  marketPolicy: "AdminsOnly",
  ref: clubRef,
  factoryRef,
  createdAt: "2026-01-01T00:00:00Z",
  kind: "PublicClub",
  memberCap: "256",
  adminCap: "5",
  listing: null,
  requests: [],
  creatorTrack: "Official",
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
  // Club market 1 is not settled yet.
  live: ["1"],
});
const scopedKey = {
  operator: d.operator,
  protocolName: d.namespace,
  marketId: "1",
  scope: factoryRef,
};
const market = c("BinaryMarket", "club-market", {
  operator: d.operator,
  protocolName: d.namespace,
  marketId: "1",
  creator: owner,
  terms,
  status: "Open",
  createdAt: "2026-01-01T00:00:00Z",
  openedAt: "2026-01-01T00:00:00Z",
  factory: factoryRef,
  access: clubRef,
});
const reserve = c("MarketReserve", "club-reserve", {
  key: scopedKey,
  vault: d.vault,
  creator: owner,
  terms,
  factory: "factory",
  assetDecimals: "6",
  completeSets: "0",
  cash: null,
});
const snapshot = {
  deployment: d,
  contracts: [policy, registry, factory, market, reserve, admission, ...roots],
  quotes: [],
};
const plan = (party, action, values, target = "club", owned = [club]) =>
  buildPlan(party, snapshot, owned, { action, target, values });
const args = (p) => p.command.ExerciseCommand.choiceArgument;
const choice = (p) => p.command.ExerciseCommand.choice;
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

test("a wallet with a creator grant creates a club through the registry", () => {
  const p = plan(carol, "createClub", { name: "Book club" }, "registry", []);
  assert.equal(choice(p), "ClubRegistry_CreateClub");
  assert.deepEqual(args(p), {
    owner: carol,
    name: "Book club",
    kind: "PrivateClub",
  });
  assert.equal(
    args(
      plan(
        carol,
        "createClub",
        { name: "Fans", kind: "PublicClub" },
        "registry",
        [],
      ),
    ).kind,
    "PublicClub",
  );
  // The owner already owns the maximum (2) clubs.
  assert.throws(
    () => plan(owner, "createClub", { name: "Third" }, "registry", []),
    /maximum number of clubs/,
  );
  assert.throws(
    () => plan(carol, "createClub", { name: " padded" }, "registry", []),
    /Club names/,
  );
});

test("invitations: admins invite, invitees accept or decline", () => {
  assert.equal(
    choice(plan(owner, "clubInvite", { wallet: "dave::4" })),
    "Club_Invite",
  );
  assert.throws(
    () => plan(bob, "clubInvite", { wallet: "dave::4" }),
    /club admins/,
  );
  assert.throws(
    () => plan(owner, "clubInvite", { wallet: bob }),
    /already a member/,
  );
  assert.throws(
    () => plan(owner, "clubInvite", { wallet: "not a party" }),
    /valid Canton party/,
  );
  const accept = plan(carol, "clubAccept", {});
  assert.deepEqual(
    [choice(accept), args(accept)],
    ["Club_Accept", { invitee: carol }],
  );
  assert.throws(() => plan(bob, "clubAccept", {}), /no invitation/);
  assert.equal(choice(plan(carol, "clubDecline", {})), "Club_Decline");
  assert.deepEqual(args(plan(owner, "clubRevoke", { wallet: carol })), {
    actor: owner,
    invitee: carol,
  });
  assert.throws(
    () => plan(owner, "clubClear", {}),
    /No invitation has expired/,
  );
});

test("roles, removal and leaving sync the club factory", () => {
  const promote = plan(owner, "clubSetAdmin", {
    wallet: bob,
    makeAdmin: "true",
  });
  assert.deepEqual(args(promote), {
    wallet: bob,
    makeAdmin: true,
    factory: "club-factory",
  });
  assert(promote.dependencies.includes("club-factory"));
  assert.throws(
    () => plan(bob, "clubSetAdmin", { wallet: bob, makeAdmin: "true" }),
    /club owner/,
  );
  assert.throws(
    () => plan(owner, "clubSetAdmin", { wallet: carol, makeAdmin: "true" }),
    /not a member/,
  );
  assert.equal(
    choice(plan(owner, "clubRemove", { wallet: bob })),
    "Club_RemoveMember",
  );
  assert.throws(
    () => plan(owner, "clubRemove", { wallet: owner }),
    /owner cannot be removed/,
  );
  assert.deepEqual(args(plan(bob, "clubLeave", {})), {
    wallet: bob,
    factory: "club-factory",
  });
  assert.throws(() => plan(owner, "clubLeave", {}), /Transfer ownership/);
  assert.deepEqual(args(plan(owner, "clubNominate", { wallet: bob })), {
    nominee: bob,
  });
  assert.deepEqual(args(plan(owner, "clubNominate", { wallet: "" })), {
    nominee: null,
  });
  assert.throws(() => plan(bob, "clubAcceptOwnership", {}), /nominated owner/);
});

test("club markets are created with the club as proof, members-only or public", () => {
  const p = plan(
    owner,
    "factoryCreate",
    { terms: standard, access: "club" },
    "club-factory",
  );
  assert.equal(choice(p), "MarketFactory_Create");
  assert.deepEqual(args(p).proof, { policy: "club", evidence: [] });
  assert.deepEqual(args(p).access, { tag: "Restricted", value: clubRef });
  const open = plan(
    owner,
    "factoryCreate",
    { terms: standard, access: "public" },
    "club-factory",
  );
  assert.deepEqual(args(open).access, { tag: "Public", value: {} });
  // Bob is a member, not an admin, under the admins-only policy.
  assert.throws(
    () => plan(bob, "factoryCreate", { terms: standard }, "club-factory"),
    /club admins/,
  );
  const anyMember = {
    ...club,
    data: { ...club.data, marketPolicy: "AnyMember" },
  };
  assert.equal(
    args(
      plan(bob, "factoryCreate", { terms: standard }, "club-factory", [
        anyMember,
      ]),
    ).proof.policy,
    "club",
  );
  assert.throws(
    () => plan(carol, "factoryCreate", { terms: standard }, "club-factory", []),
    /club members/,
  );
});

test("members-only club markets need the club as trading proof", () => {
  const bobBalance = {
    ...balance,
    id: "bob-balance",
    data: { ...balance.data, owner: bob },
  };
  const p = plan(bob, "split", { quantity: "1" }, "club-reserve", [
    club,
    bobBalance,
  ]);
  assert.deepEqual(args(p).eligibility, { policy: "club", evidence: [] });
  const carolBalance = {
    ...balance,
    id: "carol-balance",
    data: { ...balance.data, owner: carol },
  };
  assert.throws(
    () =>
      plan(carol, "split", { quantity: "1" }, "club-reserve", [
        club,
        carolBalance,
      ]),
    /club members/,
  );
});

test("only club-factory markets are club scoped; protocol markets never throw", async () => {
  const { clubScoped } = await import("../lib/canton/model.ts");
  const { market } = await import("./fixtures/canton.mjs");
  const ref = (factoryId) => ({
    operator: d.operator,
    namespace: d.namespace,
    factoryId,
  });
  const factory = (id, factoryId, policy) =>
    c("OutcomiaMarketFactory", id, { ref: ref(factoryId), policy });
  const contracts = [
    market,
    factory("club-f", "club-1", { tag: "ByPolicy", value: clubRef }),
    factory("open-f", "public", { tag: "AnyParty", value: {} }),
  ];
  // A protocol-root market has no issuing factory.
  assert.equal(clubScoped(contracts, market.data), false);
  assert.equal(
    clubScoped(contracts, { ...market.data, factory: ref("club-1") }),
    true,
  );
  assert.equal(
    clubScoped(contracts, { ...market.data, factory: ref("public") }),
    false,
  );
  // A scope whose factory is not in the catalog is not treated as a club market.
  assert.equal(
    clubScoped(contracts, { ...market.data, factory: ref("gone") }),
    false,
  );
});

test("the operator clears orders of wallets that left the club", () => {
  const order = (id, owner, side) =>
    c("LimitOrder", id, {
      key: scopedKey,
      vault: d.vault,
      owner,
      instrument,
      factory: balance.data.factory,
      outcome: "Yes",
      side,
      price: "0.4",
      quantity: "2",
      orderId: id === "carol-bid" ? "1" : "2",
    });
  const departed = order("carol-bid", carol, "Buy"),
    current = order("bob-ask", bob, "Sell");
  const book = c("OrderBook", "club-book", {
    key: scopedKey,
    vault: d.vault,
    creator: owner,
    terms,
    orders: [{ order: "carol-bid" }, { order: "bob-ask" }],
    fees: { amount: "0", cash: null },
  });
  const carolBalance = {
    ...balance,
    id: "carol-balance",
    data: { ...balance.data, owner: carol },
  };
  const view = { ...snapshot, contracts: [...snapshot.contracts, book] };
  const owned = [club, departed, current, carolBalance];
  const clear = (party, target) =>
    buildPlan(party, view, owned, { action: "clearDeparted", target });
  const p = clear(d.operator, "carol-bid");
  assert.equal(choice(p), "OrderBook_CancelIneligible");
  assert.equal(p.command.ExerciseCommand.contractId, "club-book");
  assert.equal(args(p).order, "carol-bid");
  assert.equal(args(p).policy, "club");
  assert.equal(args(p).balance, "carol-balance");
  // Bob is still a member, and only the operator clears.
  assert.throws(() => clear(d.operator, "bob-ask"), /can still trade/);
  assert.throws(() => clear(owner, "carol-bid"), /Operator wallet required/);
});

const listed = (visibility, verifiedBy = admin) => ({
  ...club,
  data: {
    ...club.data,
    listing: {
      visibility,
      topic: "Chess",
      description: "",
      verifiedBy,
      updatedAt: "2026-01-01T00:00:00Z",
    },
  },
});

test("ownership moves through the registry, which keeps owned counts", () => {
  const nominated = { ...club, data: { ...club.data, pendingOwner: bob } };
  const p = plan(bob, "clubAcceptOwnership", {}, "club", [nominated]);
  assert.equal(choice(p), "ClubRegistry_AcceptOwnership");
  assert.equal(p.command.ExerciseCommand.contractId, "registry");
  assert.deepEqual(args(p), {
    nominee: bob,
    club: "club",
    factory: "club-factory",
  });
});

test("owners list public clubs; root admins verify; private clubs never list", () => {
  assert.deepEqual(
    args(
      plan(owner, "clubSetListing", {
        visibility: "OpenToAll",
        topic: "Chess",
        description: "Puzzles",
      }),
    ),
    { visibility: "OpenToAll", topic: "Chess", description: "Puzzles" },
  );
  assert.throws(
    () => plan(bob, "clubSetListing", { topic: "Chess" }),
    /club owner/,
  );
  assert.throws(
    () => plan(owner, "clubSetListing", { topic: " pad" }),
    /Topics/,
  );
  const hidden = { ...club, data: { ...club.data, kind: "PrivateClub" } };
  assert.throws(
    () => plan(owner, "clubSetListing", { topic: "Chess" }, "club", [hidden]),
    /Only public clubs/,
  );
  const v = plan(admin, "clubVerifyListing", {}, "club", [
    listed("RequestToJoin", null),
  ]);
  assert.equal(choice(v), "Club_VerifyListing");
  assert.deepEqual(args(v), {
    verifier: admin,
    protocol: "policy",
    verified: true,
  });
  assert.throws(
    () =>
      plan(bob, "clubVerifyListing", {}, "club", [
        listed("RequestToJoin", null),
      ]),
    /administrator/,
  );
});

test("join requests and open joins follow the verified listing and caps", () => {
  const requestable = listed("RequestToJoin");
  assert.deepEqual(
    args(plan(carol, "clubRequestJoin", { note: "hi" }, "club", [requestable])),
    { requester: carol, note: "hi" },
  );
  assert.throws(
    () =>
      plan(carol, "clubRequestJoin", {}, "club", [
        listed("RequestToJoin", null),
      ]),
    /does not accept/,
  );
  assert.throws(
    () => plan(carol, "clubJoinOpen", {}, "club", [requestable]),
    /not open/,
  );
  const pending = {
    ...requestable,
    data: {
      ...requestable.data,
      requests: [
        { requester: "dave::4", note: "", expiresAt: "2099-01-01T00:00:00Z" },
      ],
    },
  };
  assert.equal(
    choice(
      plan(owner, "clubApproveRequest", { wallet: "dave::4" }, "club", [
        pending,
      ]),
    ),
    "Club_ApproveRequest",
  );
  assert.throws(
    () =>
      plan(bob, "clubApproveRequest", { wallet: "dave::4" }, "club", [pending]),
    /club admins/,
  );
  const full = { ...pending, data: { ...pending.data, memberCap: "2" } };
  assert.throws(
    () =>
      plan(owner, "clubApproveRequest", { wallet: "dave::4" }, "club", [full]),
    /member limit/,
  );
  assert.equal(
    choice(
      plan("dave::4", "clubCloseRequest", { wallet: "dave::4" }, "club", [
        pending,
      ]),
    ),
    "Club_CloseRequest",
  );
  const open = listed("OpenToAll");
  assert.deepEqual(args(plan(carol, "clubJoinOpen", {}, "club", [open])), {
    wallet: carol,
  });
  assert.throws(
    () => plan(bob, "clubJoinOpen", {}, "club", [open]),
    /already a member/,
  );
});

test("admins are capped and only the operator sets club rules", () => {
  const capped = { ...club, data: { ...club.data, adminCap: "1" } };
  assert.throws(
    () =>
      plan(owner, "clubSetAdmin", { wallet: bob, makeAdmin: "true" }, "club", [
        capped,
      ]),
    /maximum number of admins/,
  );
  const rules = {
    publicMemberCap: "200",
    privateMemberCap: "50",
    maxOwnedClubs: "3",
    maxClubAdmins: "4",
  };
  const p = plan(d.operator, "setClubRules", rules, "registry", []);
  assert.equal(choice(p), "ClubRegistry_SetRules");
  assert.deepEqual(args(p), {
    replacementRules: { ...rules, clubShareBps: "0", deposit: null },
  });
  assert.equal(
    args(
      plan(
        d.operator,
        "setClubRules",
        { ...rules, clubShareBps: "1000" },
        "registry",
        [],
      ),
    ).replacementRules.clubShareBps,
    "1000",
  );
  assert.throws(
    () =>
      plan(
        d.operator,
        "setClubRules",
        { ...rules, clubShareBps: "5001" },
        "registry",
        [],
      ),
    /clubShareBps/,
  );
  assert.throws(
    () => plan(owner, "setClubRules", rules, "registry", []),
    /Operator wallet/,
  );
  assert.throws(
    () =>
      plan(
        d.operator,
        "setClubRules",
        { ...rules, publicMemberCap: "300" },
        "registry",
        [],
      ),
    /between 1 and 256/,
  );
  assert.equal(
    choice(plan(d.operator, "clubApplyRules", {})),
    "Club_ApplyRules",
  );
});

const clubBook = c("OrderBook", "club-book", {
  key: scopedKey,
  vault: d.vault,
  creator: owner,
  terms,
  marketCreatedAt: "2026-01-01T00:00:00Z",
  factory: "factory",
  assetDecimals: "6",
  nextOrderId: "1",
  orders: [],
  fees: { amount: "0.003", cash: "fee-cash" },
  clubShareBps: "2000",
  clubFees: "0.0006",
});
const withBook = { ...snapshot, contracts: [...snapshot.contracts, clubBook] };
const bookPlan = (party, action, values) =>
  buildPlan(party, withBook, [club], { action, target: "club-book", values });

test("the club owner withdraws the club's fees; the operator only the rest", () => {
  const p = bookPlan(owner, "clubWithdrawFees", { amount: "0.0006" });
  assert.equal(choice(p), "Club_WithdrawFees");
  assert.equal(p.command.ExerciseCommand.contractId, "club");
  assert.deepEqual(args(p), { book: "club-book", amount: "0.0006" });
  assert.equal(p.context, true);
  assert.throws(
    () => bookPlan(bob, "clubWithdrawFees", { amount: "0.0006" }),
    /club owner/,
  );
  assert.throws(
    () => bookPlan(owner, "clubWithdrawFees", { amount: "0.0007" }),
    /owed to the club/,
  );
  assert.equal(
    choice(bookPlan(d.operator, "withdrawFees", { amount: "0.0024" })),
    "OrderBook_WithdrawFees",
  );
  assert.throws(
    () => bookPlan(d.operator, "withdrawFees", { amount: "0.003" }),
    /not owed to a club/,
  );
});

test("only the operator sets a bounded club share on club books", () => {
  assert.deepEqual(args(bookPlan(d.operator, "clubSetShare", { bps: "500" })), {
    bps: "500",
  });
  assert.throws(
    () => bookPlan(owner, "clubSetShare", { bps: "500" }),
    /Operator wallet/,
  );
  assert.throws(
    () => bookPlan(d.operator, "clubSetShare", { bps: "5001" }),
    /0 to 5,000/,
  );
});

/** The snapshot with the registry's grants replaced. */
const withCreators = (creators) => ({
  ...snapshot,
  contracts: snapshot.contracts.map((x) =>
    x.id === "registry" ? { ...x, data: { ...x.data, creators } } : x,
  ),
});
const grants = (wallets) =>
  list(registry.data.creators).filter(([w]) => wallets.includes(w));
function list(value) {
  return Array.isArray(value) ? value : [];
}

test("creating a club or accepting ownership needs a creator grant", () => {
  const noCarol = withCreators(grants([owner, bob]));
  assert.throws(
    () =>
      buildPlan(carol, noCarol, [], {
        action: "createClub",
        target: "registry",
        values: { name: "Book club" },
      }),
    /club creator grant/,
  );
  const nominated = { ...club, data: { ...club.data, pendingOwner: bob } };
  assert.throws(
    () =>
      buildPlan(bob, withCreators(grants([owner, carol])), [nominated], {
        action: "clubAcceptOwnership",
        target: "club",
      }),
    /club creator grant/,
  );
});

test("protocol admins grant and revoke club creators", () => {
  const dave = "dave::4";
  const p = plan(
    admin,
    "grantCreator",
    { wallet: dave, track: "Forecaster" },
    "registry",
    [],
  );
  assert.equal(choice(p), "ClubRegistry_GrantCreator");
  assert.equal(p.command.ExerciseCommand.contractId, "registry");
  assert.deepEqual(args(p), {
    admin,
    roles: "policy",
    wallet: dave,
    track: "Forecaster",
  });
  assert.deepEqual(p.dependencies.sort(), ["policy", "registry"]);
  const grantFails = (party, values, pattern) =>
    assert.throws(
      () => plan(party, "grantCreator", values, "registry", []),
      pattern,
    );
  grantFails(owner, { wallet: dave, track: "Official" }, /administrator/);
  grantFails(admin, { wallet: carol, track: "Event" }, /already has/);
  grantFails(admin, { wallet: dave, track: "Wizard" }, /track/);
  grantFails(admin, { wallet: "dave", track: "Official" }, /Canton party/);
  const r = plan(admin, "revokeCreator", { wallet: carol }, "registry", []);
  assert.equal(choice(r), "ClubRegistry_RevokeCreator");
  assert.deepEqual(args(r), { admin, roles: "policy", wallet: carol });
  assert.throws(
    () => plan(admin, "revokeCreator", { wallet: dave }, "registry", []),
    /no club creator grant/,
  );
  assert.throws(
    () => plan(owner, "revokeCreator", { wallet: carol }, "registry", []),
    /administrator/,
  );
});

test("registries and clubs decode their grants and creator track", () => {
  const decoded = decodeContracts([event(registry), event(club)], d);
  assert.deepEqual(
    decoded.map((x) => x.kind),
    ["ClubRegistry", "Club"],
  );
  assert.equal(creatorGrant(decoded[0], carol)?.track, "Official");
  assert.equal(creatorGrant(decoded[0], "dave::4"), null);
  assert.equal(creatorGrant(undefined, carol), null);
  assert.equal(trackLabel("ActiveMember"), "Active member");
  const badGrant = {
    ...registry,
    data: {
      ...registry.data,
      creators: [[carol, { track: "Wizard", grantedBy: admin, grantedAt: "" }]],
    },
  };
  assert.throws(() => decodeContracts([event(badGrant)], d), /track/);
  assert.throws(() =>
    decodeContracts(
      [event({ ...club, data: { ...club.data, creatorTrack: null } })],
      d,
    ),
  );
});

test("owners switch the club type within the registry's caps", () => {
  const p = plan(owner, "clubSetKind", { kind: "PrivateClub" });
  assert.equal(choice(p), "Club_SetKind");
  assert.deepEqual(args(p), {
    registry: "registry",
    replacementKind: "PrivateClub",
  });
  assert.ok(p.dependencies.includes("registry"));
  assert.throws(
    () => plan(bob, "clubSetKind", { kind: "PrivateClub" }),
    /club owner/,
  );
  assert.throws(
    () => plan(owner, "clubSetKind", { kind: "PublicClub" }),
    /already has this type/,
  );
  // Two members do not fit a private cap of one.
  const tight = {
    ...snapshot,
    contracts: snapshot.contracts.map((x) =>
      x.id === "registry"
        ? {
            ...x,
            data: {
              ...x.data,
              rules: { ...x.data.rules, privateMemberCap: "1" },
            },
          }
        : x,
    ),
  };
  assert.throws(
    () =>
      buildPlan(owner, tight, [club], {
        action: "clubSetKind",
        target: "club",
        values: { kind: "PrivateClub" },
      }),
    /more members than a private club allows/,
  );
  const privateClub = { ...club, data: { ...club.data, kind: "PrivateClub" } };
  assert.deepEqual(
    args(
      buildPlan(owner, tight, [privateClub], {
        action: "clubSetKind",
        target: "club",
        values: { kind: "PublicClub" },
      }),
    ),
    { registry: "registry", replacementKind: "PublicClub" },
  );
});

/** The club market's final result: voided, so no dispute. */
const clubFinal = c("FinalResolution", "club-final", {
  proposal: { key: scopedKey, terms, outcome: "Invalid" },
  finalizedAt: "2026-03-01T00:00:00Z",
  dispute: null,
  voidedBy: admin,
});
const paidBook = { ...clubBook, data: { ...clubBook.data, clubFees: "0" } };
/** The snapshot with these contracts replacing (by ID) or joining it. */
const withContracts = (...extra) => ({
  ...snapshot,
  contracts: [
    ...snapshot.contracts.filter((x) => !extra.some((e) => e.id === x.id)),
    ...extra,
  ],
});
const settle = (contracts, party = bob, action = "clubSettleMarket") =>
  buildPlan(party, contracts, [], {
    action,
    target: action === "clubSettleMarket" ? "club-final" : "club-multi-final",
  });

test("anyone settles a finished club market once the club's fees are withdrawn", () => {
  const p = settle(withContracts(clubFinal, paidBook));
  assert.equal(choice(p), "OutcomiaFactory_SettleMarket");
  assert.equal(p.command.ExerciseCommand.contractId, "club-factory");
  assert.deepEqual(args(p), {
    actor: bob,
    final: "club-final",
    book: "club-book",
  });
  assert.ok(p.dependencies.includes("club-book"));
  assert.ok(p.dependencies.includes("club-factory"));
  assert.throws(
    () => settle(withContracts(clubFinal, clubBook)),
    /club's fees/,
  );
  const penalized = {
    ...clubFinal,
    data: {
      ...clubFinal.data,
      voidedBy: null,
      dispute: { disputer: carol, outcome: "NoWins", clubPenaltyDue: true },
    },
  };
  assert.throws(
    () => settle(withContracts(penalized, paidBook)),
    /penalty is due/,
  );
  const cleared = {
    ...penalized,
    data: {
      ...penalized.data,
      dispute: { ...penalized.data.dispute, clubPenaltyDue: false },
    },
  };
  assert.equal(
    choice(settle(withContracts(cleared, paidBook))),
    "OutcomiaFactory_SettleMarket",
  );
  const settled = { ...factory, data: { ...factory.data, live: [] } };
  assert.throws(
    () => settle(withContracts(clubFinal, paidBook, settled)),
    /already settled/,
  );
  // Protocol-root and non-club factory markets have no club to settle.
  const rootFinal = {
    ...clubFinal,
    data: {
      ...clubFinal.data,
      proposal: {
        ...clubFinal.data.proposal,
        key: { ...scopedKey, scope: null },
      },
    },
  };
  assert.throws(
    () => settle(withContracts(rootFinal, paidBook)),
    /Only club markets/,
  );
  const open = {
    ...factory,
    data: { ...factory.data, policy: { tag: "Open", value: {} } },
  };
  assert.throws(
    () => settle(withContracts(clubFinal, paidBook, open)),
    /Only club markets/,
  );
  // Another market's book never stands in.
  const otherBook = {
    ...paidBook,
    data: { ...paidBook.data, key: { ...scopedKey, marketId: "2" } },
  };
  assert.throws(() => settle(withContracts(clubFinal, otherBook)), /OrderBook/);
  assert.throws(
    () =>
      buildPlan(bob, withContracts(clubFinal, paidBook), [], {
        action: "clubSettleMultiMarket",
        target: "club-final",
      }),
    /does not match/,
  );
});

test("multi-outcome club markets settle with their own book", () => {
  const multiFinal = c("MultiFinal", "club-multi-final", {
    proposal: {
      key: scopedKey,
      terms: { question: "Who wins?" },
      result: { tag: "InvalidResult", value: {} },
    },
    finalizedAt: "2026-03-01T00:00:00Z",
    dispute: null,
    voidedBy: admin,
  });
  const multiBook = c("MultiBook", "club-multi-book", {
    key: scopedKey,
    clubFees: "0",
  });
  // The binary book of the same number is not this market's.
  const p = settle(
    withContracts(multiFinal, multiBook, paidBook),
    owner,
    "clubSettleMultiMarket",
  );
  assert.equal(choice(p), "OutcomiaFactory_SettleMultiMarket");
  assert.deepEqual(args(p), {
    actor: owner,
    final: "club-multi-final",
    book: "club-multi-book",
  });
  const owed = { ...multiBook, data: { ...multiBook.data, clubFees: "0.5" } };
  assert.throws(
    () =>
      settle(withContracts(multiFinal, owed), owner, "clubSettleMultiMarket"),
    /club's fees/,
  );
});

test("the owner closes a club once every club market is settled", () => {
  const settled = { ...factory, data: { ...factory.data, live: [] } };
  const close = (party, contracts = withContracts(settled)) =>
    buildPlan(party, contracts, [club], {
      action: "clubClose",
      target: "club",
    });
  const p = close(owner);
  assert.equal(choice(p), "ClubRegistry_CloseClub");
  assert.equal(p.command.ExerciseCommand.contractId, "registry");
  // A club without a deposit moves no tokens: empty extra arguments.
  assert.deepEqual(args(p), {
    owner,
    club: "club",
    factory: "club-factory",
    extraArgs: { context: { values: {} }, meta: { values: {} } },
  });
  assert.equal(p.context, false);
  assert.ok(p.dependencies.includes("club-factory"));
  assert.throws(() => close(bob), /club owner/);
  assert.throws(() => close(owner, snapshot), /Settle every club market/);
});

test("factories decode their live club markets", () => {
  const [decoded] = decodeContracts([event(factory)], d);
  assert.deepEqual(liveMarkets(decoded), ["1"]);
  assert.throws(() =>
    decodeContracts(
      [event({ ...factory, data: { ...factory.data, live: ["x"] } })],
      d,
    ),
  );
});
