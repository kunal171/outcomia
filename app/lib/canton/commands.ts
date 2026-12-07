import {
  amount,
  cid,
  creatorGrant,
  disputeRuling,
  finalRecord,
  integer,
  list,
  marketKey,
  factoryRefKey,
  interfaceId,
  liveMarkets,
  liveFixture,
  liveSeconds,
  clubPenaltyDue,
  clubDeposit,
  depositMinimum,
  depositRule,
  depositShort,
  multiDisputeRuling,
  multiResult,
  obj,
  orderQuote,
  raw,
  sameMarket,
  scale,
  sameInstrument,
  resolverEligible,
  single,
  strandedAt,
  templateId,
  text,
  trackLabel,
  type Catalog,
  type Contract,
  type Kind,
  type RecordValue,
} from "./model.ts";
export type Action =
  | "enroll"
  | "deposit"
  | "withdraw"
  | "split"
  | "merge"
  | "buy"
  | "sell"
  | "cancel"
  | "clearDeparted"
  | "redeem"
  | "match"
  | "matchComplement"
  | "propose"
  | "fallbackPropose"
  | "correct"
  | "finalize"
  | "bind"
  | "withdrawFees"
  | "create"
  | "reserve"
  | "book"
  | "open"
  | "close"
  | "cancelDraft"
  | "setFee"
  | "setAdmins"
  | "factoryCreate"
  | "factoryClose"
  | "factoryPropose"
  | "createInviteList"
  | "setInvites"
  | "createClub"
  | "clubInvite"
  | "clubAccept"
  | "clubDecline"
  | "clubRevoke"
  | "clubClear"
  | "clubPolicy"
  | "clubSetAdmin"
  | "clubRemove"
  | "clubLeave"
  | "clubNominate"
  | "clubAcceptOwnership"
  | "setClubRules"
  | "clubApplyRules"
  | "clubSetListing"
  | "clubCloseListing"
  | "clubVerifyListing"
  | "clubRequestJoin"
  | "clubApproveRequest"
  | "clubCloseRequest"
  | "clubJoinOpen"
  | "clubSetShare"
  | "clubWithdrawFees"
  | "multiSplit"
  | "multiMerge"
  | "multiRedeem"
  | "multiClose"
  | "multiPropose"
  | "multiCorrect"
  | "multiFinalize"
  | "multiBind"
  | "multiBuy"
  | "multiSell"
  | "multiCancel"
  | "multiClearDeparted"
  | "multiMatch"
  | "multiWithdrawFees"
  | "multiSetShare"
  | "clubWithdrawMultiFees"
  | "multiMatchFullSet"
  | "setDisputeWindow"
  | "dispute"
  | "rule"
  | "expireDispute"
  | "claimBond"
  | "updateDisputes"
  | "multiDispute"
  | "multiRule"
  | "multiExpireDispute"
  | "voidStranded"
  | "multiVoidStranded"
  | "grantCreator"
  | "revokeCreator"
  | "clubSetKind"
  | "clubSettleMarket"
  | "clubSettleMultiMarket"
  | "clubClose"
  | "clubTopUpDeposit"
  | "clubWithdrawDeposit"
  | "clubOpenDeposit"
  | "liveRegister"
  | "livePause"
  | "liveResume"
  | "liveCancel"
  | "liveSettle"
  | "liveCorrect"
  | "liveOperatorAdd"
  | "liveOperatorRemove"
  | "challenge"
  | "acceptChallenge"
  | "cancelChallenge"
  | "expireChallenge";
export type Intent = { action: Action; target: string; values?: RecordValue };
export type Command = {
  ExerciseCommand: {
    templateId: string;
    contractId: string;
    choice: string;
    choiceArgument: RecordValue;
  };
};
export type Plan = {
  command: Command;
  context: boolean;
  /** Registry context only discloses contracts; the choice takes no extraArgs. */
  disclosureOnly?: boolean;
  instrument?: RecordValue;
  dependencies: string[];
};
/** Inputs: a verified party, one current catalog, wallet-visible private contracts
 * and a UI intent. Rejects stale/ambiguous roots, unauthorized roles, ownership
 * mismatches and invalid money/increments. Returns one fixed choice plus the
 * disclosure dependencies; registry preparation and signing happen separately.
 * Ledger checks remain authoritative if state/time changes after this preflight.
 */
export function buildPlan(
  party: string,
  catalog: Catalog,
  owned: Contract[],
  intent: Intent,
): Plan {
  const d = catalog.deployment,
    v = intent.values ?? {},
    all = [
      ...new Map(
        [...catalog.contracts, ...owned].map((c) => [c.id, c]),
      ).values(),
    ];
  const target = all.find((c) => c.id === intent.target);
  if (!target) throw new Error("Contract is stale. Refresh and try again.");
  const expected: Record<Action, Kind> = {
    enroll: "AssetAdmission",
    deposit: "AssetBalance",
    withdraw: "AssetBalance",
    split: "MarketReserve",
    merge: "MarketReserve",
    buy: "OrderBook",
    sell: "OrderBook",
    cancel: "LimitOrder",
    clearDeparted: "LimitOrder",
    redeem: "SettledReserve",
    match: "OrderBook",
    matchComplement: "OrderBook",
    propose: "BinaryMarket",
    fallbackPropose: "BinaryMarket",
    correct: "ResolutionProposal",
    finalize: "ResolutionProposal",
    bind: "MarketReserve",
    withdrawFees: "OrderBook",
    create: "Protocol",
    reserve: "BinaryMarket",
    book: "BinaryMarket",
    open: "BinaryMarket",
    close: "BinaryMarket",
    cancelDraft: "BinaryMarket",
    setFee: "Protocol",
    setAdmins: "Protocol",
    factoryCreate: "OutcomiaMarketFactory",
    factoryClose: "BinaryMarket",
    factoryPropose: "BinaryMarket",
    createInviteList: "OutcomiaMarketFactory",
    setInvites: "InviteListPolicy",
    createClub: "ClubRegistry",
    clubInvite: "Club",
    clubAccept: "Club",
    clubDecline: "Club",
    clubRevoke: "Club",
    clubClear: "Club",
    clubPolicy: "Club",
    clubSetAdmin: "Club",
    clubRemove: "Club",
    clubLeave: "Club",
    clubNominate: "Club",
    clubAcceptOwnership: "Club",
    setClubRules: "ClubRegistry",
    clubApplyRules: "Club",
    clubSetListing: "Club",
    clubCloseListing: "Club",
    clubVerifyListing: "Club",
    clubRequestJoin: "Club",
    clubApproveRequest: "Club",
    clubCloseRequest: "Club",
    clubJoinOpen: "Club",
    clubSetShare: "OrderBook",
    clubWithdrawFees: "OrderBook",
    multiSplit: "MultiReserve",
    multiMerge: "MultiReserve",
    multiRedeem: "MultiSettledReserve",
    multiClose: "MultiMarket",
    multiPropose: "MultiMarket",
    multiCorrect: "MultiProposal",
    multiFinalize: "MultiProposal",
    multiBind: "MultiReserve",
    multiBuy: "MultiBook",
    multiSell: "MultiBook",
    multiCancel: "MultiOrder",
    multiClearDeparted: "MultiOrder",
    multiMatch: "MultiBook",
    multiWithdrawFees: "MultiBook",
    multiSetShare: "MultiBook",
    clubWithdrawMultiFees: "MultiBook",
    multiMatchFullSet: "MultiBook",
    setDisputeWindow: "BinaryMarket",
    dispute: "ResolutionProposal",
    rule: "DisputedProposal",
    expireDispute: "DisputedProposal",
    claimBond: "BondForfeit",
    updateDisputes: "DisputeSettings",
    multiDispute: "MultiProposal",
    multiRule: "DisputedMultiProposal",
    multiExpireDispute: "DisputedMultiProposal",
    voidStranded: "BinaryMarket",
    multiVoidStranded: "MultiMarket",
    grantCreator: "ClubRegistry",
    revokeCreator: "ClubRegistry",
    clubSetKind: "Club",
    clubSettleMarket: "FinalResolution",
    clubSettleMultiMarket: "MultiFinal",
    clubClose: "Club",
    clubTopUpDeposit: "Club",
    clubWithdrawDeposit: "Club",
    clubOpenDeposit: "Club",
    liveRegister: "BinaryMarket",
    livePause: "BinaryMarket",
    liveResume: "OrderBook",
    liveCancel: "LimitOrder",
    liveSettle: "BinaryMarket",
    liveCorrect: "ResolutionProposal",
    liveOperatorAdd: "LiveOperators",
    liveOperatorRemove: "LiveOperators",
    challenge: "MarketReserve",
    acceptChallenge: "Challenge",
    cancelChallenge: "Challenge",
    expireChallenge: "Challenge",
  };
  if (target.kind !== expected[intent.action])
    throw new Error("Action does not match this contract type.");
  const policy = single(catalog.contracts, "Protocol"),
    admins = list(policy.data.admins);
  const operator = () => {
    if (party !== d.operator) throw new Error("Operator wallet required.");
  };
  const admin = () => {
    if (!admins.includes(party))
      throw new Error("Active administrator required.");
  };
  const owner = (c: Contract) => {
    if (c.data.owner !== party)
      throw new Error("This account or position belongs to another wallet.");
  };
  const key =
    target.kind === "BinaryMarket" ||
    target.kind === "DisputedProposal" ||
    target.kind === "DisputedMultiProposal" ||
    target.data.key
      ? marketKey(finalRecord(target))
      : "";
  const find = (kind: Kind) =>
    single(
      all.filter((c) => c.kind === kind && sameMarket(c, key)),
      kind,
    );
  const terms = target.data.terms
    ? obj(target.data.terms)
    : target.kind === "DisputedProposal" ||
        target.kind === "DisputedMultiProposal"
      ? obj(obj(target.data.proposal).terms)
      : undefined;
  // Club deposit plans set the deposit token here.
  let instrument = terms
    ? obj(terms.collateral)
    : target.data.instrument
      ? obj(target.data.instrument)
      : undefined;
  const account = (accountOwner = party) =>
    single(
      owned.filter(
        (c) =>
          c.kind === "AssetBalance" &&
          c.data.owner === accountOwner &&
          instrument &&
          obj(c.data.instrument).admin === instrument.admin &&
          obj(c.data.instrument).id === instrument.id &&
          (!target.data.factory || c.data.factory === target.data.factory),
      ),
      "AssetBalance",
    );
  const lots = () => {
    const rows = owned.filter(
      (c) =>
        c.kind === "PositionLot" &&
        c.data.owner === party &&
        sameMarket(c, key),
    );
    if (!rows.length) throw new Error("No available position lots.");
    return rows.slice(0, 16);
  };
  const quantity = () => {
    const q = integer(v.quantity);
    if (
      q <= BigInt(0) ||
      !terms ||
      q % integer(terms.quantityLot) !== BigInt(0)
    )
      throw new Error("Quantity must follow this market's contract lot.");
    return q.toString();
  };
  const positive = () => {
    if (raw(v.amount) <= BigInt(0)) throw new Error("Amount must be positive.");
    return text(v.amount);
  };
  const creator = () => {
    admin();
    if (target.data.creator !== party)
      throw new Error("Market creator wallet required.");
  };
  let root = target,
    choice = "",
    args: RecordValue = {},
    context = false,
    disclosureOnly = false;
  const dependencies = new Set<string>([target.id, policy.id]);
  const use = (c: Contract) => {
    dependencies.add(c.id);
    return c.id;
  };
  /** Every indexed order of the target book, from wallet-visible contracts. */
  const snapshotOrders = () =>
    list(target.data.orders)
      .map(obj)
      .map((ref) => {
        const o = owned.find(
          (c) => c.kind === "LimitOrder" && c.id === ref.order,
        );
        if (!o) throw new Error("Incomplete matching snapshot. Refresh.");
        use(o);
        return o;
      });
  const currentMarket = () => {
    const m = find("BinaryMarket");
    if (
      m.data.status !== "Open" ||
      Date.parse(text(obj(m.data.terms).closeAt)) <= Date.now()
    )
      throw new Error("Market is not open for new orders.");
    return use(m);
  };
  const approval = () => ({
    feePolicy: policy.id,
    expectedFeeRevision: text(policy.data.feeRevision),
    expectedFeeTerms: {
      takerFeeBps: text(policy.data.takerFeeBps),
      assetDecimals: text(target.data.assetDecimals),
    },
  });
  /** The operator's dispute settings, disclosed with the command. */
  const disputeSettings = () => single(catalog.contracts, "DisputeSettings");
  /** The factory instance that issued a scoped market or proposal. */
  const factoryFor = (scope: unknown) => {
    const wanted = factoryRefKey(scope);
    return single(
      catalog.contracts.filter(
        (c) =>
          c.kind === "OutcomiaMarketFactory" &&
          factoryRefKey(c.data.ref) === wanted,
      ),
      "OutcomiaMarketFactory",
    );
  };
  const factoryAdmin = (factory: Contract) => {
    if (!list(factory.data.admins).includes(party))
      throw new Error("Admin of this market's factory required.");
  };
  /** Restricted markets need the current policy contract named by the market;
   * public markets send no proof. The ledger rechecks everything. */
  const eligibilityFor = (market: Contract, who: string) => {
    const policy = accessPolicy(all, market);
    if (!policy) return null;
    if (excludedBy(policy, who))
      throw new Error(
        policy.kind === "Club"
          ? "Only current club members can trade in this market."
          : "This wallet is not invited to this market.",
      );
    return { policy: use(policy), evidence: [] };
  };
  /** The club factory a club keeps in sync, for admin changes. */
  const clubFactory = (club: Contract) => factoryFor(club.data.factoryRef);
  const clubAdmin = (club: Contract) => {
    if (!list(club.data.admins).includes(party))
      throw new Error("Only club admins can do this.");
  };
  const clubMember = (club: Contract, who: string) => {
    if (!list(club.data.members).includes(who))
      throw new Error("That wallet is not a member of this club.");
  };
  /** The club's deposit escrow, disclosed from the catalog; it also sets
   * the deposit token for registry context. */
  const depositEscrow = (club: Contract) => {
    const state = clubDeposit(club);
    if (!state) throw new Error("Open the club's deposit first.");
    const escrow = catalog.contracts.find(
      (c) => c.kind === "ClubDeposit" && c.id === state.escrow,
    );
    if (!escrow) throw new Error("Contract is stale. Refresh and try again.");
    use(escrow);
    instrument = obj(escrow.data.instrument);
    return { state, escrow };
  };
  const clubOwner = (club: Contract, message: string) => {
    if (club.data.owner !== party) throw new Error(message);
  };
  const walletValue = () => {
    const w = text(v.wallet).trim();
    if (!/^[A-Za-z0-9:_-]+::[A-Za-z0-9:_-]+$/.test(w))
      throw new Error("Enter a valid Canton party.");
    return w;
  };
  const notFactoryMarket = () => {
    if (target.data.factory)
      throw new Error("This market is managed through its factory.");
  };
  const multiLots = () => {
    const rows = owned.filter(
      (c) =>
        c.kind === "MultiLot" && c.data.owner === party && sameMarket(c, key),
    );
    if (!rows.length) throw new Error("No available position lots.");
    return rows.slice(0, 16);
  };
  const outcomeCount = () => (terms ? list(terms.outcomes).length : 0);
  /** An outcome index of this market, as the ledger's Int text. */
  const outcomeIndex = () => {
    const i = Number(v.outcome);
    if (!Number.isInteger(i) || i < 0 || i >= outcomeCount())
      throw new Error("Choose one of this market's outcomes.");
    return String(i);
  };
  const openMulti = () => {
    const m = find("MultiMarket");
    if (
      m.data.status !== "Open" ||
      Date.parse(text(obj(m.data.terms).closeAt)) <= Date.now()
    )
      throw new Error("Market is not open for new orders.");
    return m;
  };
  /** Every indexed order of the target multi book, from wallet-visible contracts. */
  const multiSnapshot = () =>
    list(target.data.orders)
      .map(obj)
      .map((ref) => {
        const o = owned.find(
          (c) => c.kind === "MultiOrder" && c.id === ref.order,
        );
        if (!o) throw new Error("Incomplete matching snapshot. Refresh.");
        use(o);
        return o;
      });
  /** How this wallet may run GameDay live markets: an active protocol admin
   * presents the protocol, a live operator the deployment's operator list. */
  const liveAuthority = () => {
    if (admins.includes(party)) return { tag: "AsAdmin", value: policy.id };
    const desk = single(catalog.contracts, "LiveOperators");
    if (!list(desk.data.liveOperators).includes(party))
      throw new Error("Only an admin or a live operator can run live markets.");
    return { tag: "AsLiveOperator", value: use(desk) };
  };
  const liveOnly = (c: Contract) => {
    if (!liveFixture(c)) throw new Error("This market is not a live market.");
  };
  /** True before a market's fallback resolver may act; live settling and
   * corrections stop then. */
  const primary = (t: RecordValue) =>
    !t.fallback || Date.now() < Date.parse(text(obj(t.fallback).availableAt));
  const indexedIn = (book: Contract) => {
    if (!list(book.data.orders).some((r) => obj(r).order === target.id))
      throw new Error("Order is no longer open.");
  };
  let interfaceRoot: string | null = null;
  switch (intent.action) {
    case "enroll":
      root = single(catalog.contracts, "VaultAuthority");
      choice = "VaultAuthority_OpenBalance";
      args = { owner: party, admission: use(target) };
      break;
    case "deposit":
    case "withdraw": {
      if (target.kind !== "AssetBalance") throw new Error("Balance required.");
      owner(target);
      const value = positive();
      if (
        intent.action === "withdraw" &&
        raw(value) > raw(target.data.available)
      )
        throw new Error("Amount exceeds available balance.");
      choice =
        intent.action === "deposit"
          ? "AssetBalance_Deposit"
          : "AssetBalance_Withdraw";
      args = { amount: value };
      if (intent.action === "deposit")
        args.admission = use(
          single(
            catalog.contracts.filter(
              (c) =>
                c.kind === "AssetAdmission" &&
                sameInstrument(c.data.instrument, instrument) &&
                c.data.factory === target.data.factory,
            ),
            "AssetAdmission",
          ),
        );
      context = true;
      break;
    }
    case "buy":
    case "sell": {
      if (target.kind !== "OrderBook" || !terms)
        throw new Error("Order book required.");
      const q = quantity(),
        side = intent.action,
        outcome = v.outcome === "No" ? "No" : "Yes";
      const quote = orderQuote(
        text(v.price),
        q,
        text(terms.priceTick),
        text(terms.quantityLot),
        text(policy.data.takerFeeBps),
        text(target.data.assetDecimals),
      );
      args = {
        owner: party,
        market: currentMarket(),
        outcome,
        price: text(v.price),
        quantity: q,
        ...approval(),
        eligibility: eligibilityFor(find("BinaryMarket"), party),
      };
      if (side === "buy") {
        const balance = account();
        if (raw(quote.debit) > raw(balance.data.available))
          throw new Error(
            "Deposit enough collateral for the order and fee reserve.",
          );
        args.balance = use(balance);
        choice = "OrderBook_PlaceBuy";
        context = true;
      } else {
        const positions = lots();
        if (
          positions.reduce(
            (sum, c) => sum + integer(c.data[outcome === "Yes" ? "yes" : "no"]),
            BigInt(0),
          ) < integer(q)
        )
          throw new Error("Insufficient outcome contracts.");
        args.positions = positions.map(use);
        choice = "OrderBook_PlaceSell";
      }
      break;
    }
    case "cancel": {
      if (target.kind !== "LimitOrder") throw new Error("Order required.");
      owner(target);
      root = find("OrderBook");
      if (!list(root.data.orders).some((r) => obj(r).order === target.id))
        throw new Error("Order is no longer open.");
      choice = "OrderBook_Cancel";
      args = {
        owner: party,
        order: target.id,
        balance: target.data.side === "Buy" ? use(account()) : null,
      };
      context = true;
      break;
    }
    case "clearDeparted": {
      // A departed club member's (or uninvited party's) resting order cannot
      // fill. The operator clears it; backing returns to the owner.
      operator();
      if (target.kind !== "LimitOrder") throw new Error("Order required.");
      root = find("OrderBook");
      if (!list(root.data.orders).some((r) => obj(r).order === target.id))
        throw new Error("Order is no longer open.");
      const market = find("BinaryMarket"),
        orderOwner = text(target.data.owner),
        policy = accessPolicy(all, market);
      if (!policy || !excludedBy(policy, orderOwner))
        throw new Error("This owner can still trade in this market.");
      choice = "OrderBook_CancelIneligible";
      args = {
        market: currentMarket(),
        order: target.id,
        policy: use(policy),
        balance: target.data.side === "Buy" ? use(account(orderOwner)) : null,
      };
      context = true;
      break;
    }
    case "split":
    case "merge": {
      if (target.kind !== "MarketReserve")
        throw new Error("An unsettled reserve is required.");
      choice =
        intent.action === "split"
          ? "MarketReserve_Split"
          : "MarketReserve_Merge";
      args = { owner: party, balance: use(account()), quantity: quantity() };
      if (intent.action === "split") {
        args.market = currentMarket();
        args.eligibility = eligibilityFor(find("BinaryMarket"), party);
      } else args.positions = lots().map(use);
      context = true;
      break;
    }
    case "redeem": {
      if (target.kind !== "SettledReserve")
        throw new Error("Final reserve is not ready for claims.");
      const positions = lots();
      choice = "SettledReserve_Redeem";
      args = {
        owner: party,
        balance: use(account()),
        positions: positions.map(use),
      };
      context = true;
      break;
    }
    case "match": {
      operator();
      if (target.kind !== "OrderBook") throw new Error("Order book required.");
      const outcome = v.outcome === "No" ? "No" : "Yes",
        orders = snapshotOrders().filter((o) => o.data.outcome === outcome);
      const buy = bestOrder(orders, "Buy"),
        sell = bestOrder(orders, "Sell");
      if (!buy || !sell || raw(buy.data.price) < raw(sell.data.price))
        throw new Error("No crossed orders to match.");
      choice = "OrderBook_MatchBest";
      args = {
        market: currentMarket(),
        outcome,
        buyerBalance: use(account(text(buy.data.owner))),
        sellerBalance: use(account(text(sell.data.owner))),
        buyerEligibility: eligibilityFor(
          find("BinaryMarket"),
          text(buy.data.owner),
        ),
        sellerEligibility: eligibilityFor(
          find("BinaryMarket"),
          text(sell.data.owner),
        ),
      };
      context = true;
      break;
    }
    case "matchComplement": {
      // Complete-set fill between the YES and NO heads of one side: two buys
      // mint pairs (prices sum to at least 1), two sells merge them (at most 1).
      operator();
      if (target.kind !== "OrderBook") throw new Error("Order book required.");
      const side = v.side === "Sell" ? "Sell" : "Buy",
        orders = snapshotOrders().filter((o) => o.data.side === side);
      const yes = bestOrder(
          orders.filter((o) => o.data.outcome === "Yes"),
          side,
        ),
        no = bestOrder(
          orders.filter((o) => o.data.outcome === "No"),
          side,
        );
      const total = yes && no ? raw(yes.data.price) + raw(no.data.price) : null;
      if (total === null || (side === "Buy" ? total < scale : total > scale))
        throw new Error("No complementary orders to match.");
      const market = find("BinaryMarket");
      choice = "OrderBook_MatchComplement";
      args = {
        market: currentMarket(),
        reserve: use(find("MarketReserve")),
        side,
        yesBalance: use(account(text(yes!.data.owner))),
        noBalance: use(account(text(no!.data.owner))),
        yesEligibility: eligibilityFor(market, text(yes!.data.owner)),
        noEligibility: eligibilityFor(market, text(no!.data.owner)),
      };
      context = true;
      break;
    }
    case "propose":
      notFactoryMarket();
      creator();
      if (!resolverEligible(target.data, party))
        throw new Error("Resolution is not available in this time window.");
      choice = "Binary_ProposeResolution";
      args = {
        protocol: policy.id,
        disputes: use(disputeSettings()),
        outcome: resolutionOutcome(v.outcome),
        evidence: evidence(v.evidence),
      };
      break;
    case "fallbackPropose":
      notFactoryMarket();
      admin();
      if (
        party === target.data.creator ||
        !resolverEligible(target.data, party)
      )
        throw new Error("Fallback is not available in this time window.");
      choice = "Binary_ProposeFallback";
      args = {
        resolver: party,
        protocol: policy.id,
        disputes: use(disputeSettings()),
        outcome: resolutionOutcome(v.outcome),
        evidence: evidence(v.evidence),
      };
      break;
    case "correct": {
      const scope = obj(target.data.key).scope;
      let roles = policy.id;
      if (scope) {
        const factory = factoryFor(scope);
        factoryAdmin(factory);
        roles = use(factory);
        if (Date.now() >= Date.parse(text(target.data.finalizableAt)))
          throw new Error("Correction window is closed.");
      } else {
        admin();
        if (
          !resolverEligible(target.data, party) ||
          Date.now() >= Date.parse(text(target.data.finalizableAt))
        )
          throw new Error("Correction window is closed.");
      }
      choice = "ResolutionProposal_Correct";
      args = {
        resolver: party,
        roles,
        replacementOutcome: resolutionOutcome(v.outcome),
        replacementEvidence: evidence(v.evidence),
      };
      break;
    }
    case "finalize":
      operator();
      if (Date.now() < Date.parse(text(target.data.finalizableAt)))
        throw new Error("Review delay has not elapsed.");
      if (Date.now() < Date.parse(text(target.data.disputeEndsAt)))
        throw new Error("The dispute window is still open.");
      choice = "ResolutionProposal_Finalize";
      break;
    case "setDisputeWindow": {
      // Before a result is proposed, a protocol-root market may shorten its
      // own window: 15 minutes up to the regular window.
      notFactoryMarket();
      creator();
      const settings = disputeSettings(),
        seconds = Number(text(v.windowSeconds));
      if (
        !Number.isInteger(seconds) ||
        seconds < 900 ||
        seconds > Number(integer(settings.data.publicWindowSeconds))
      )
        throw new Error(
          "The dispute window must be 15 minutes up to the regular window.",
        );
      choice = "Binary_SetDisputeWindow";
      args = {
        protocol: policy.id,
        disputes: use(settings),
        windowSeconds: String(seconds),
      };
      break;
    }
    case "dispute": {
      const now = Date.now(),
        settings = disputeSettings();
      if (
        now < Date.parse(text(target.data.proposedAt)) ||
        now >= Date.parse(text(target.data.disputeEndsAt))
      )
        throw new Error("The dispute window is closed.");
      const lot = owned.find(
        (c) =>
          c.kind === "PositionLot" &&
          c.data.owner === party &&
          sameMarket(c, key) &&
          integer(c.data.yes) + integer(c.data.no) > BigInt(0),
      );
      if (!lot)
        throw new Error("Only holders of this market's contracts can dispute.");
      const balance = account();
      if (
        raw(balance.data.available) <
        integer(settings.data.bondUnits) * scale
      )
        throw new Error("This balance cannot cover the dispute bond.");
      choice = "ResolutionProposal_Dispute";
      args = {
        disputer: party,
        settings: use(settings),
        holding: use(lot),
        balance: use(balance),
      };
      context = true;
      break;
    }
    case "rule":
    case "expireDispute": {
      const proposal = obj(target.data.proposal),
        t = obj(proposal.terms),
        fallback = t.fallback ? obj(t.fallback).resolver : null,
        expiresAt = Date.parse(text(target.data.expiresAt));
      const bond = catalog.contracts.find(
        (c) => c.kind === "BondEscrow" && c.id === target.data.bond,
      );
      if (!bond) throw new Error("The dispute bond is not visible. Refresh.");
      use(bond);
      context = true;
      if (intent.action === "expireDispute") {
        if (
          ![
            d.operator,
            proposal.creator,
            proposal.proposedBy,
            target.data.disputer,
            fallback,
          ].includes(party)
        )
          throw new Error("Only a party to this dispute can expire it.");
        if (Date.now() < expiresAt)
          throw new Error("The ruling period has not ended.");
        choice = "DisputedProposal_Expire";
        args = { actor: party };
        disclosureOnly = true;
        break;
      }
      admin();
      if (
        [proposal.creator, proposal.proposedBy, target.data.disputer, fallback]
          .filter(Boolean)
          .includes(party)
      )
        throw new Error("This admin cannot rule on this market.");
      if (Date.now() >= expiresAt)
        throw new Error("The ruling period has ended.");
      const scope = obj(proposal.key).scope;
      let scopeRoles: string | null = null;
      if (scope) {
        const factory = factoryFor(scope);
        if (list(factory.data.admins).includes(party))
          throw new Error(
            "An admin of the issuing factory cannot rule on its markets.",
          );
        scopeRoles = use(factory);
      }
      const ruling = disputeRuling(v.ruling, v.outcome);
      if (ruling.tag === "Overturn" && ruling.value === proposal.outcome)
        throw new Error("Overturn must name another outcome.");
      choice = "DisputedProposal_Rule";
      args = { admin: party, roles: policy.id, scopeRoles, ruling };
      break;
    }
    case "updateDisputes": {
      // Windows in days and a whole-token bond, as on Solana; the ruling
      // period, extension and readers keep their values.
      operator();
      const days = (name: string) => {
        const seconds = Math.round(Number(text(v[name])) * 86400);
        if (!Number.isFinite(seconds) || seconds < 900 || seconds > 2592000)
          throw new Error("Dispute windows must be 15 minutes to 30 days.");
        return String(seconds);
      };
      const bond = Number(text(v.bondUnits)),
        treasury = text(v.treasury).trim();
      if (!Number.isInteger(bond) || bond < 1 || bond > 1000000)
        throw new Error("The bond must be 1 to 1,000,000 whole tokens.");
      if (
        !/^[A-Za-z0-9:_-]+::[A-Za-z0-9:_-]+$/.test(treasury) ||
        treasury === target.data.vault
      )
        throw new Error("Enter a valid treasury party other than the vault.");
      choice = "DisputeSettings_Update";
      args = {
        replacement: {
          ...target.data,
          publicWindowSeconds: days("publicWindowDays"),
          factoryWindowSeconds: days("factoryWindowDays"),
          bondUnits: String(bond),
          treasury,
        },
      };
      break;
    }
    case "claimBond":
      if (target.data.beneficiary !== party)
        throw new Error("This bond belongs to another wallet.");
      choice = "BondForfeit_Claim";
      context = true;
      break;
    case "bind":
      operator();
      choice = "MarketReserve_BindResolution";
      args = { resolution: use(find("FinalResolution")) };
      break;
    case "withdrawFees":
      operator();
      choice = "OrderBook_WithdrawFees";
      args = { amount: positive() };
      if (
        raw(v.amount) >
        raw(obj(target.data.fees).amount) - raw(target.data.clubFees ?? "0")
      )
        throw new Error("Amount exceeds the fees not owed to a club.");
      context = true;
      break;
    case "clubSetShare": {
      operator();
      const bps = Number(text(v.bps));
      if (!Number.isInteger(bps) || bps < 0 || bps > 5000)
        throw new Error("The club share must be 0 to 5,000 basis points.");
      if (bps > 0 && !obj(target.data.key).scope)
        throw new Error("Only club markets carry a club share.");
      choice = "OrderBook_SetClubShare";
      args = { bps: String(bps) };
      break;
    }
    case "clubWithdrawFees": {
      // The owner withdraws through their club, which proves the book is one
      // of the club's markets; the wallet receives the club's fees.
      const scope = obj(target.data.key).scope;
      const club = owned.find(
        (c) =>
          c.kind === "Club" &&
          !!scope &&
          factoryRefKey(c.data.factoryRef) === factoryRefKey(scope),
      );
      if (!club || club.data.owner !== party)
        throw new Error("Only the club owner can withdraw club fees.");
      const amount = positive();
      if (raw(amount) > raw(target.data.clubFees ?? "0"))
        throw new Error("Amount exceeds the fees owed to the club.");
      root = club;
      choice = "Club_WithdrawFees";
      args = { book: use(target), amount };
      context = true;
      break;
    }
    case "create":
      admin();
      root = policy;
      choice = "Protocol_CreateBinary";
      args = { creator: party, terms: marketTerms(v.terms) };
      break;
    case "reserve":
    case "book": {
      notFactoryMarket();
      creator();
      const admission = single(
        catalog.contracts.filter(
          (c) =>
            c.kind === "AssetAdmission" &&
            sameInstrument(c.data.instrument, instrument),
        ),
        "AssetAdmission",
      );
      root = single(
        catalog.contracts,
        intent.action === "reserve" ? "PositionRegistry" : "OrderRegistry",
      );
      choice =
        intent.action === "reserve"
          ? "PositionRegistry_CreateReserve"
          : "OrderRegistry_CreateBook";
      args = {
        creator: party,
        protocol: policy.id,
        market: use(target),
        admission: use(admission),
      };
      if (intent.action === "book") args.reserve = use(find("MarketReserve"));
      break;
    }
    case "open":
      notFactoryMarket();
      creator();
      choice = "Binary_Open";
      args = { protocol: policy.id };
      break;
    case "close":
      notFactoryMarket();
      creator();
      choice = "Binary_Close";
      args = { protocol: policy.id, reason: text(v.reason) };
      break;
    case "cancelDraft":
      if (target.data.creator !== party)
        throw new Error("Market creator wallet required.");
      choice = "Binary_CancelDraft";
      break;
    case "setFee":
      operator();
      root = policy;
      if (integer(v.amount) > BigInt(1000))
        throw new Error("Fee must be 0–1000 basis points.");
      choice = "Protocol_SetTakerFee";
      args = { replacementFeeBps: text(v.amount) };
      break;
    case "setAdmins":
      operator();
      root = policy;
      {
        const admins = list(v.admins).map(text);
        if (
          admins.length > 64 ||
          !admins.includes(party) ||
          new Set(admins).size !== admins.length
        )
          throw new Error(
            "Administrators must be unique and include the operator.",
          );
        choice = "Protocol_SetAdmins";
        args = { replacementAdmins: admins };
      }
      break;
    case "multiSplit":
    case "multiMerge": {
      args = { owner: party, balance: use(account()), quantity: quantity() };
      if (intent.action === "multiSplit") {
        const m = find("MultiMarket");
        if (
          m.data.status !== "Open" ||
          Date.parse(text(obj(m.data.terms).closeAt)) <= Date.now()
        )
          throw new Error("Market is not open for new positions.");
        choice = "MultiReserve_Split";
        args.market = use(m);
        args.eligibility = eligibilityFor(m, party);
      } else {
        choice = "MultiReserve_Merge";
        args.positions = multiLots().map(use);
      }
      context = true;
      break;
    }
    case "multiRedeem":
      choice = "MultiSettled_Redeem";
      args = {
        owner: party,
        balance: use(account()),
        positions: multiLots().map(use),
      };
      context = true;
      break;
    case "multiClose":
    case "multiPropose": {
      const factory = factoryFor(obj(target.data.key).scope);
      factoryAdmin(factory);
      if (intent.action === "multiClose") {
        if (target.data.status !== "Open")
          throw new Error("Only an open market can close.");
        choice = "Multi_Close";
        args = { actor: party, roles: use(factory), reason: text(v.reason) };
      } else {
        const t = obj(target.data.terms);
        if (Date.now() < Date.parse(text(t.earliestResolutionAt ?? t.closeAt)))
          throw new Error("Resolution is not available yet.");
        choice = "Multi_Propose";
        args = {
          actor: party,
          roles: use(factory),
          disputes: use(disputeSettings()),
          result: multiResultArg(v.result, outcomeCount()),
          evidence: evidence(v.evidence),
        };
      }
      break;
    }
    case "multiCorrect": {
      const factory = factoryFor(obj(target.data.key).scope);
      factoryAdmin(factory);
      if (Date.now() >= Date.parse(text(target.data.finalizableAt)))
        throw new Error("Correction window is closed.");
      choice = "MultiProposal_Correct";
      args = {
        resolver: party,
        roles: use(factory),
        replacementResult: multiResultArg(v.result, outcomeCount()),
        replacementEvidence: evidence(v.evidence),
      };
      break;
    }
    case "multiFinalize":
      operator();
      if (Date.now() < Date.parse(text(target.data.finalizableAt)))
        throw new Error("Review delay has not elapsed.");
      if (Date.now() < Date.parse(text(target.data.disputeEndsAt)))
        throw new Error("The dispute window is still open.");
      choice = "MultiProposal_Finalize";
      break;
    case "multiDispute": {
      const now = Date.now(),
        settings = disputeSettings();
      if (
        now < Date.parse(text(target.data.proposedAt)) ||
        now >= Date.parse(text(target.data.disputeEndsAt))
      )
        throw new Error("The dispute window is closed.");
      const lot = owned.find(
        (c) =>
          c.kind === "MultiLot" &&
          c.data.owner === party &&
          sameMarket(c, key) &&
          list(c.data.counts).some((n) => integer(n) > BigInt(0)),
      );
      if (!lot)
        throw new Error("Only holders of this market's contracts can dispute.");
      const balance = account();
      if (
        raw(balance.data.available) <
        integer(settings.data.bondUnits) * scale
      )
        throw new Error("This balance cannot cover the dispute bond.");
      choice = "MultiProposal_Dispute";
      args = {
        disputer: party,
        settings: use(settings),
        holding: use(lot),
        balance: use(balance),
      };
      context = true;
      break;
    }
    case "multiRule":
    case "multiExpireDispute": {
      // Multi-outcome markets are always factory markets with no fallback.
      const proposal = obj(target.data.proposal),
        expiresAt = Date.parse(text(target.data.expiresAt));
      const bond = catalog.contracts.find(
        (c) => c.kind === "BondEscrow" && c.id === target.data.bond,
      );
      if (!bond) throw new Error("The dispute bond is not visible. Refresh.");
      use(bond);
      context = true;
      if (intent.action === "multiExpireDispute") {
        if (
          ![
            d.operator,
            proposal.creator,
            proposal.proposedBy,
            target.data.disputer,
          ].includes(party)
        )
          throw new Error("Only a party to this dispute can expire it.");
        if (Date.now() < expiresAt)
          throw new Error("The ruling period has not ended.");
        choice = "DisputedMultiProposal_Expire";
        args = { actor: party };
        disclosureOnly = true;
        break;
      }
      admin();
      if (
        [proposal.creator, proposal.proposedBy, target.data.disputer].includes(
          party,
        )
      )
        throw new Error("This admin cannot rule on this market.");
      if (Date.now() >= expiresAt)
        throw new Error("The ruling period has ended.");
      const factory = factoryFor(obj(proposal.key).scope);
      if (list(factory.data.admins).includes(party))
        throw new Error(
          "An admin of the issuing factory cannot rule on its markets.",
        );
      const ruling = multiDisputeRuling(v.ruling, outcomeCount());
      if (
        ruling.tag === "MultiOverturn" &&
        multiResult(proposal.result).winner === Number(ruling.value)
      )
        throw new Error("Overturn must name another outcome.");
      choice = "DisputedMultiProposal_Rule";
      args = {
        admin: party,
        roles: policy.id,
        scopeRoles: use(factory),
        ruling,
      };
      break;
    }
    case "voidStranded":
    case "multiVoidStranded": {
      // Sixty days after the resolution time with no proposal, a protocol
      // admin with no role in the market voids it as Invalid. Factory
      // markets need an admin outside the issuing factory.
      admin();
      const t = obj(target.data.terms),
        fallback = t.fallback ? obj(t.fallback).resolver : null;
      if (target.data.openedAt == null)
        throw new Error("Only a previously opened market can be voided.");
      if (Date.now() < strandedAt(t))
        throw new Error("This market cannot be voided yet.");
      if ([target.data.creator, fallback].includes(party))
        throw new Error("This admin cannot void this market.");
      const multi = target.kind === "MultiMarket",
        scope = multi ? obj(target.data.key).scope : target.data.factory;
      let scopeRoles: string | null = null;
      if (scope) {
        const factory = factoryFor(scope);
        if (list(factory.data.admins).includes(party))
          throw new Error(
            "An admin of the issuing factory cannot void its markets.",
          );
        scopeRoles = use(factory);
      }
      choice = multi ? "Multi_VoidStranded" : "Binary_VoidStranded";
      args = { admin: party, roles: policy.id, scopeRoles };
      break;
    }
    case "multiBind":
      operator();
      choice = "MultiReserve_BindResolution";
      args = { resolution: use(find("MultiFinal")) };
      break;
    case "multiBuy":
    case "multiSell": {
      const q = quantity(),
        outcome = outcomeIndex(),
        m = openMulti();
      const quote = orderQuote(
        text(v.price),
        q,
        text(terms!.priceTick),
        text(terms!.quantityLot),
        text(policy.data.takerFeeBps),
        text(target.data.assetDecimals),
      );
      args = {
        owner: party,
        market: use(m),
        outcome,
        price: text(v.price),
        quantity: q,
        ...approval(),
        eligibility: eligibilityFor(m, party),
      };
      if (intent.action === "multiBuy") {
        const balance = account();
        if (raw(quote.debit) > raw(balance.data.available))
          throw new Error(
            "Deposit enough collateral for the order and fee reserve.",
          );
        args.balance = use(balance);
        choice = "MultiBook_PlaceBuy";
        context = true;
      } else {
        const positions = multiLots();
        if (
          positions.reduce(
            (sum, c) => sum + integer(list(c.data.counts)[Number(outcome)]),
            BigInt(0),
          ) < integer(q)
        )
          throw new Error("Insufficient outcome contracts.");
        args.positions = positions.map(use);
        choice = "MultiBook_PlaceSell";
      }
      break;
    }
    case "multiCancel":
      owner(target);
      root = find("MultiBook");
      indexedIn(root);
      choice = "MultiBook_Cancel";
      args = {
        owner: party,
        order: target.id,
        balance: target.data.side === "Buy" ? use(account()) : null,
      };
      context = true;
      break;
    case "multiClearDeparted": {
      operator();
      root = find("MultiBook");
      indexedIn(root);
      const m = openMulti(),
        orderOwner = text(target.data.owner),
        access = accessPolicy(all, m);
      if (!access || !excludedBy(access, orderOwner))
        throw new Error("This owner can still trade in this market.");
      choice = "MultiBook_CancelIneligible";
      args = {
        market: use(m),
        order: target.id,
        policy: use(access),
        balance: target.data.side === "Buy" ? use(account(orderOwner)) : null,
      };
      context = true;
      break;
    }
    case "multiMatch": {
      operator();
      const outcome = outcomeIndex(),
        m = openMulti(),
        orders = multiSnapshot().filter(
          (o) => String(o.data.outcome) === outcome,
        );
      const buy = bestOrder(orders, "Buy"),
        sell = bestOrder(orders, "Sell");
      if (!buy || !sell || raw(buy.data.price) < raw(sell.data.price))
        throw new Error("No crossed orders to match.");
      choice = "MultiBook_MatchBest";
      args = {
        market: use(m),
        outcome,
        buyerBalance: use(account(text(buy.data.owner))),
        sellerBalance: use(account(text(sell.data.owner))),
        buyerEligibility: eligibilityFor(m, text(buy.data.owner)),
        sellerEligibility: eligibilityFor(m, text(sell.data.owner)),
      };
      context = true;
      break;
    }
    case "multiMatchFullSet": {
      // One head per outcome on one side: buys mint sets when their limits
      // sum to at least 1, sells merge them when the sum is at most 1.
      operator();
      const side = v.side === "Sell" ? "Sell" : "Buy",
        m = openMulti(),
        orders = multiSnapshot(),
        heads = Array.from({ length: outcomeCount() }, (_, i) =>
          bestOrder(
            orders.filter((o) => String(o.data.outcome) === String(i)),
            side,
          ),
        );
      if (heads.some((h) => !h))
        throw new Error("Every outcome needs an order on this side.");
      const total = heads.reduce(
        (sum, h) => sum + raw(h!.data.price),
        BigInt(0),
      );
      if (side === "Buy" ? total < scale : total > scale)
        throw new Error(
          side === "Buy"
            ? "Best bids sum to less than 1: no set to mint."
            : "Best asks sum to more than 1: no set to merge.",
        );
      choice = "MultiBook_MatchFullSet";
      args = {
        market: use(m),
        reserve: use(find("MultiReserve")),
        side,
        balances: heads.map((h) => use(account(text(h!.data.owner)))),
        eligibility: heads.map((h) => eligibilityFor(m, text(h!.data.owner))),
      };
      context = true;
      break;
    }
    case "multiWithdrawFees":
      operator();
      choice = "MultiBook_WithdrawFees";
      args = { amount: positive() };
      if (
        raw(v.amount) >
        raw(obj(target.data.fees).amount) - raw(target.data.clubFees ?? "0")
      )
        throw new Error("Amount exceeds the fees not owed to a club.");
      context = true;
      break;
    case "multiSetShare": {
      operator();
      const bps = Number(text(v.bps));
      if (!Number.isInteger(bps) || bps < 0 || bps > 5000)
        throw new Error("The club share must be 0 to 5,000 basis points.");
      choice = "MultiBook_SetClubShare";
      args = { bps: String(bps) };
      break;
    }
    case "clubWithdrawMultiFees": {
      const scope = obj(target.data.key).scope;
      const club = owned.find(
        (c) =>
          c.kind === "Club" &&
          !!scope &&
          factoryRefKey(c.data.factoryRef) === factoryRefKey(scope),
      );
      if (!club || club.data.owner !== party)
        throw new Error("Only the club owner can withdraw club fees.");
      const amount = positive();
      if (raw(amount) > raw(target.data.clubFees ?? "0"))
        throw new Error("Amount exceeds the fees owed to the club.");
      root = club;
      choice = "Club_WithdrawMultiFees";
      args = { book: use(target), amount };
      context = true;
      break;
    }
    case "factoryCreate": {
      const creation = obj(target.data.policy);
      let proof: RecordValue | null = null,
        club: Contract | undefined;
      if (creation.tag === "ByPolicy") {
        // Club factories: the creator presents the club as creation proof.
        const wanted = factoryRefKey(creation.value);
        club = owned.find(
          (c) => c.kind === "Club" && factoryRefKey(c.data.ref) === wanted,
        );
        if (!club)
          throw new Error("Only club members can create markets here.");
        clubMember(club, party);
        if (
          club.data.marketPolicy !== "AnyMember" &&
          !list(club.data.admins).includes(party)
        )
          throw new Error("Only club admins can create markets in this club.");
        if (depositShort(club))
          throw new Error(
            "The club's security deposit is below its minimum; the owner must top it up to create markets.",
          );
        proof = { policy: use(club), evidence: [] };
      } else if (!mayCreate(creation, party))
        throw new Error(
          "This factory's creation policy does not allow this wallet.",
        );
      const terms = standardTerms(v.terms);
      const collateral = obj(terms.collateral);
      if (
        !list(target.data.assets).some((a) =>
          sameInstrument(obj(a).instrument, collateral),
        )
      )
        throw new Error("This factory does not admit that collateral.");
      let access: RecordValue = { tag: "Public", value: {} };
      if (v.access === "club") {
        if (!club) throw new Error("Members-only access needs a club factory.");
        access = { tag: "Restricted", value: obj(club.data.ref) };
      } else if (v.access === "invite") {
        const list_ = owned.find(
          (c) => c.kind === "InviteListPolicy" && c.id === text(v.policy),
        );
        if (!list_ || list_.data.manager !== party)
          throw new Error("Choose an invite list you manage.");
        access = { tag: "Restricted", value: obj(list_.data.ref) };
      }
      interfaceRoot = interfaceId(d, "MarketFactory");
      choice = "MarketFactory_Create";
      args = { creator: party, terms, access, proof };
      break;
    }
    case "factoryClose":
    case "factoryPropose": {
      if (!target.data.factory)
        throw new Error("This market is managed through the protocol root.");
      const factory = factoryFor(target.data.factory);
      factoryAdmin(factory);
      if (intent.action === "factoryClose") {
        if (target.data.status !== "Open")
          throw new Error("Only an open market can close.");
        choice = "Binary_FactoryClose";
        args = { actor: party, roles: use(factory), reason: text(v.reason) };
      } else {
        const t = obj(target.data.terms);
        const earliest = Date.parse(text(t.earliestResolutionAt ?? t.closeAt));
        if (Date.now() < earliest)
          throw new Error("Resolution is not available yet.");
        choice = "Binary_FactoryPropose";
        args = {
          actor: party,
          roles: use(factory),
          disputes: use(disputeSettings()),
          outcome: resolutionOutcome(v.outcome),
          evidence: evidence(v.evidence),
        };
      }
      break;
    }
    case "createInviteList": {
      if (!mayCreate(target.data.policy, party))
        throw new Error(
          "This factory's creation policy does not allow this wallet.",
        );
      choice = "OutcomiaFactory_CreateInviteList";
      args = { manager: party, parties: invitees(v.parties) };
      break;
    }
    case "setInvites":
      if (target.data.manager !== party)
        throw new Error("Only the invite list's manager can edit it.");
      choice = "InviteList_Set";
      args = { replacementParties: invitees(v.parties) };
      break;
    case "createClub": {
      const name = text(v.name);
      if (!name || name.trim() !== name || name.length > 64)
        throw new Error(
          "Club names need 1 to 64 characters without outer spaces.",
        );
      const owned = Number(
        (list(target.data.owned)
          .map(list)
          .find((e) => e[0] === party) ?? [])[1] ?? 0,
      );
      if (owned >= Number(text(obj(target.data.rules).maxOwnedClubs)))
        throw new Error(
          "This wallet already owns the maximum number of clubs.",
        );
      if (!creatorGrant(target, party))
        throw new Error("This wallet needs a club creator grant.");
      choice = "ClubRegistry_CreateClub";
      args = {
        owner: party,
        name,
        kind: v.kind === "PublicClub" ? "PublicClub" : "PrivateClub",
      };
      break;
    }
    case "clubInvite": {
      clubAdmin(target);
      const invitee = walletValue();
      if (list(target.data.members).includes(invitee))
        throw new Error("That wallet is already a member.");
      choice = "Club_Invite";
      args = { inviter: party, invitee };
      break;
    }
    case "clubAccept":
    case "clubDecline": {
      const pending = list(target.data.invitations)
        .map(obj)
        .find((i) => i.invitee === party);
      if (!pending) throw new Error("There is no invitation for this wallet.");
      if (
        intent.action === "clubAccept" &&
        Date.parse(text(pending.expiresAt)) <= Date.now()
      )
        throw new Error("This invitation has expired.");
      choice = intent.action === "clubAccept" ? "Club_Accept" : "Club_Decline";
      args = { invitee: party };
      break;
    }
    case "clubRevoke":
      clubAdmin(target);
      choice = "Club_RevokeInvite";
      args = { actor: party, invitee: walletValue() };
      break;
    case "clubClear":
      if (
        !list(target.data.invitations).some(
          (i) => Date.parse(text(obj(i).expiresAt)) <= Date.now(),
        )
      )
        throw new Error("No invitation has expired.");
      choice = "Club_ClearExpired";
      args = { closer: party };
      break;
    case "clubSetKind": {
      // The owner switches type; the member cap follows the registry rules.
      // Becoming private needs at most the private cap and drops the listing.
      if (target.data.owner !== party)
        throw new Error("Only the club owner can change its type.");
      const kind = v.kind === "PublicClub" ? "PublicClub" : "PrivateClub";
      if (kind === target.data.kind)
        throw new Error("The club already has this type.");
      const registry = single(catalog.contracts, "ClubRegistry");
      if (
        kind === "PrivateClub" &&
        list(target.data.members).length >
          Number(text(obj(registry.data.rules).privateMemberCap))
      )
        throw new Error(
          "The club has more members than a private club allows.",
        );
      // Under a deposit rule a public club needs the public minimum; the
      // owner tops up first. Nothing is refunded on becoming private.
      const rule = depositRule(target.data.depositRule);
      if (
        kind === "PublicClub" &&
        rule &&
        raw(clubDeposit(target)?.amount ?? "0") < raw(rule.publicMinimum)
      )
        throw new Error(
          `Top up the deposit to the public minimum of ${rule.publicMinimum} first.`,
        );
      choice = "Club_SetKind";
      args = { registry: use(registry), replacementKind: kind };
      break;
    }
    case "clubSettleMarket":
    case "clubSettleMultiMarket": {
      // Anyone settles a finished club market: the club factory drops it from
      // its live markets once the club's fees are withdrawn and no club
      // penalty is due. The ledger rechecks the book and the scope.
      const record = finalRecord(target),
        marketScope = obj(record.key).scope;
      if (!marketScope) throw new Error("Only club markets are settled.");
      const factory = factoryFor(marketScope);
      if (obj(factory.data.policy).tag !== "ByPolicy")
        throw new Error("Only club markets are settled.");
      if (
        !liveMarkets(factory).includes(
          integer(obj(record.key).marketId).toString(),
        )
      )
        throw new Error("This club market is already settled.");
      const wanted = marketKey(record),
        book = single(
          catalog.contracts.filter(
            (c) =>
              c.kind ===
                (intent.action === "clubSettleMarket"
                  ? "OrderBook"
                  : "MultiBook") && sameMarket(c, wanted),
          ),
          intent.action === "clubSettleMarket" ? "OrderBook" : "MultiBook",
        );
      if (raw(book.data.clubFees ?? "0") > BigInt(0))
        throw new Error("Withdraw the club's fees from this market first.");
      if (clubPenaltyDue(target))
        throw new Error("A club penalty is due on this market.");
      root = factory;
      choice =
        intent.action === "clubSettleMarket"
          ? "OutcomiaFactory_SettleMarket"
          : "OutcomiaFactory_SettleMultiMarket";
      args = { actor: party, final: target.id, book: use(book) };
      break;
    }
    case "clubClose": {
      // The owner closes a club once every club market is settled; the club
      // is archived and the owner's club slot is freed.
      if (target.data.owner !== party)
        throw new Error("Only the club owner can close it.");
      const factory = clubFactory(target);
      if (liveMarkets(factory).length)
        throw new Error(
          "Settle every club market first: each must be resolved with its club fees withdrawn.",
        );
      root = single(catalog.contracts, "ClubRegistry");
      choice = "ClubRegistry_CloseClub";
      args = { owner: party, club: target.id, factory: use(factory) };
      // The whole deposit goes back to the owner. Only a funded deposit
      // moves tokens and needs registry context; otherwise the choice gets
      // empty extra arguments.
      const funded =
        !!clubDeposit(target) &&
        raw(depositEscrow(target).state.amount) > BigInt(0);
      if (funded) context = true;
      else args.extraArgs = emptyExtraArgs;
      break;
    }
    case "clubTopUpDeposit": {
      // The owner pays from their account in the deposit token, from the
      // registry factory the deposit already uses.
      clubOwner(target, "Only the club owner can top up the deposit.");
      const { state, escrow } = depositEscrow(target);
      const value = positive(),
        minimum = depositMinimum(target);
      if (minimum && raw(state.amount) + raw(value) < raw(minimum))
        throw new Error(
          `The deposit must reach this club type's minimum of ${minimum}.`,
        );
      const balance = single(
        owned.filter(
          (c) =>
            c.kind === "AssetBalance" &&
            c.data.owner === party &&
            sameInstrument(c.data.instrument, escrow.data.instrument) &&
            (escrow.data.factory == null ||
              c.data.factory === escrow.data.factory),
        ),
        "AssetBalance",
      );
      if (raw(value) > raw(balance.data.available))
        throw new Error("Amount exceeds available balance.");
      choice = "Club_TopUpDeposit";
      args = { balance: use(balance), amount: value };
      context = true;
      break;
    }
    case "clubWithdrawDeposit": {
      // The owner takes out the deposit above the current type's minimum,
      // once no club market is live.
      clubOwner(target, "Only the club owner can withdraw the deposit.");
      const { state } = depositEscrow(target);
      const factory = clubFactory(target);
      if (liveMarkets(factory).length)
        throw new Error("Settle every club market before withdrawing deposit.");
      const value = positive(),
        excess = raw(state.amount) - raw(depositMinimum(target) ?? "0");
      if (raw(value) > excess)
        throw new Error(
          `You can withdraw at most ${amount(excess > BigInt(0) ? excess : BigInt(0))}.`,
        );
      choice = "Club_WithdrawDeposit";
      args = { factory: use(factory), amount: value };
      context = true;
      break;
    }
    case "clubOpenDeposit": {
      // Clubs created before the deposit rule open an empty escrow through
      // the registry, which also applies the rule to the club.
      clubOwner(target, "Only the club owner can open its deposit.");
      if (clubDeposit(target))
        throw new Error("This club already has a deposit.");
      const registry = single(catalog.contracts, "ClubRegistry");
      if (!depositRule(obj(registry.data.rules).deposit))
        throw new Error("Club deposits are not set up yet.");
      root = registry;
      choice = "ClubRegistry_OpenDeposit";
      args = { owner: party, club: target.id };
      break;
    }
    case "liveRegister": {
      // The creator, while an admin, makes a public protocol-root market the
      // live market of one fixture: its match ID in the live feed.
      notFactoryMarket();
      creator();
      if (target.data.access != null)
        throw new Error("Only public markets can be live.");
      if (liveFixture(target)) throw new Error("This market is already live.");
      if (target.data.status !== "Draft" && target.data.status !== "Open")
        throw new Error("Only a draft or open market can be live.");
      if (integer(terms!.resolutionDelaySeconds) > BigInt(liveSeconds))
        throw new Error("A live market's review delay is at most 15 minutes.");
      if (!primary(terms!))
        throw new Error("The fallback resolver has taken over this market.");
      const settings = disputeSettings(),
        regular = integer(settings.data.publicWindowSeconds),
        window =
          target.data.disputeWindowSeconds != null
            ? integer(target.data.disputeWindowSeconds)
            : regular < BigInt(liveSeconds)
              ? regular
              : BigInt(liveSeconds);
      if (window > BigInt(liveSeconds))
        throw new Error(
          "A live market's dispute window is at most 15 minutes.",
        );
      const fixture = String(v.fixtureId ?? "").trim();
      if (!/^[1-9][0-9]{0,17}$/.test(fixture))
        throw new Error("Enter the match ID from the live feed.");
      choice = "Binary_RegisterLive";
      args = {
        protocol: policy.id,
        disputes: use(settings),
        fixtureId: fixture,
      };
      break;
    }
    case "livePause": {
      liveOnly(target);
      const authority = liveAuthority();
      if (target.data.status !== "Open")
        throw new Error("Only an open market can be paused.");
      choice = "Binary_LivePause";
      args = { actor: party, authority };
      break;
    }
    case "liveResume": {
      // A paused live market reopens through its book, once no order rests
      // on it, so nobody trades against prices from before the pause.
      const market = find("BinaryMarket");
      liveOnly(market);
      const authority = liveAuthority();
      if (market.data.status !== "Paused")
        throw new Error("Only a paused market can reopen.");
      if (Date.parse(text(obj(market.data.terms).closeAt)) <= Date.now())
        throw new Error("Trading cutoff has passed.");
      if (list(target.data.orders).length)
        throw new Error("Cancel every resting order first.");
      choice = "OrderBook_ResumeLive";
      args = { actor: party, authority, market: use(market) };
      break;
    }
    case "liveCancel": {
      // Once a live market stops trading, an admin or live operator sends a
      // resting order back to its owner. The wallet must see the order and,
      // for a buy, the owner's account, as the operator does.
      root = find("OrderBook");
      if (!list(root.data.orders).some((r) => obj(r).order === target.id))
        throw new Error("Order is no longer open.");
      // The market's one current record: the market itself, or its proposal,
      // dispute or final result.
      const records = all.filter(
        (c) =>
          (c.kind === "BinaryMarket" ||
            c.kind === "ResolutionProposal" ||
            c.kind === "DisputedProposal" ||
            c.kind === "FinalResolution") &&
          sameMarket(c, key),
      );
      if (records.length !== 1)
        throw new Error("Market record is stale. Refresh and try again.");
      const stopped = records[0];
      liveOnly(stopped);
      if (stopped.kind === "BinaryMarket" && stopped.data.status === "Open")
        throw new Error("Trading is open: pause the market first.");
      const tag = {
        BinaryMarket: "StoppedMarket",
        ResolutionProposal: "StoppedProposal",
        DisputedProposal: "StoppedDispute",
        FinalResolution: "StoppedFinal",
      }[stopped.kind as string];
      choice = "OrderBook_CancelLive";
      args = {
        actor: party,
        authority: liveAuthority(),
        stopped: { tag, value: use(stopped) },
        order: target.id,
        balance:
          target.data.side === "Buy"
            ? use(account(text(target.data.owner)))
            : null,
      };
      context = true;
      break;
    }
    case "liveSettle": {
      // Stop trading and propose the result in one step, before or after the
      // close time. The operator finalizes it after at most 15 minutes.
      liveOnly(target);
      const authority = liveAuthority();
      if (!target.data.openedAt)
        throw new Error(
          "Only a previously opened market can propose resolution.",
        );
      if (!primary(terms!))
        throw new Error("The fallback resolver has taken over this market.");
      choice = "Binary_SettleLive";
      args = {
        actor: party,
        authority,
        disputes: use(disputeSettings()),
        outcome: resolutionOutcome(v.outcome),
        evidence: evidence(v.evidence),
      };
      break;
    }
    case "liveCorrect": {
      liveOnly(target);
      const authority = liveAuthority();
      if (
        Date.now() >= Date.parse(text(target.data.finalizableAt)) ||
        !primary(terms!)
      )
        throw new Error("Correction window is closed.");
      choice = "ResolutionProposal_LiveCorrect";
      args = {
        actor: party,
        authority,
        replacementOutcome: resolutionOutcome(v.outcome),
        replacementEvidence: evidence(v.evidence),
      };
      break;
    }
    case "challenge": {
      // A stake on one side of a public protocol-root market that only the
      // invited party can take, outside the order book and with no fee.
      if (!terms) throw new Error("An unsettled reserve is required.");
      const market = find("BinaryMarket");
      if (market.data.factory || market.data.access != null)
        throw new Error("Challenges are only for public markets.");
      const invitee = String(v.invitee ?? "").trim();
      if (!/^[A-Za-z0-9:_-]+::[A-Za-z0-9:_-]+$/.test(invitee))
        throw new Error("Enter a valid Canton party.");
      if (invitee === party || invitee === d.vault)
        throw new Error("Invite another wallet.");
      const q = quantity(),
        { gross } = orderQuote(
          text(v.price),
          q,
          text(terms.priceTick),
          text(terms.quantityLot),
          "0",
          text(target.data.assetDecimals),
        ),
        balance = account();
      if (raw(gross) > raw(balance.data.available))
        throw new Error("Deposit enough collateral for the stake.");
      choice = "MarketReserve_CreateChallenge";
      args = {
        challenger: party,
        invitee,
        market: currentMarket(),
        balance: use(balance),
        outcome: v.outcome === "No" ? "No" : "Yes",
        price: text(v.price),
        quantity: q,
      };
      context = true;
      break;
    }
    case "acceptChallenge": {
      // The invitee pays the rest of one unit per contract; the stake and
      // that payment mint the pair in the market's reserve.
      if (target.data.invitee !== party)
        throw new Error("Only the invited wallet can accept this challenge.");
      const balance = account(),
        owed = integer(target.data.quantity) * scale - raw(target.data.stake);
      if (owed > raw(balance.data.available))
        throw new Error("Deposit enough collateral for your side.");
      choice = "Challenge_Accept";
      args = {
        market: currentMarket(),
        reserve: use(find("MarketReserve")),
        balance: use(balance),
      };
      context = true;
      break;
    }
    case "cancelChallenge":
      if (target.data.challenger !== party)
        throw new Error("Only the challenger can take this challenge back.");
      choice = "Challenge_Cancel";
      args = { balance: use(account()) };
      context = true;
      break;
    case "expireChallenge": {
      // Once trading stops, the operator returns the stake. Before the
      // close time it shows the market's current record as proof.
      operator();
      let stopped: RecordValue | null = null;
      if (Date.now() < Date.parse(text(target.data.closeAt))) {
        const records = all.filter(
          (c) =>
            (c.kind === "BinaryMarket" ||
              c.kind === "ResolutionProposal" ||
              c.kind === "DisputedProposal" ||
              c.kind === "FinalResolution") &&
            sameMarket(c, key),
        );
        if (records.length !== 1)
          throw new Error("Market record is stale. Refresh and try again.");
        const record = records[0];
        if (record.kind === "BinaryMarket" && record.data.status === "Open")
          throw new Error("The market trades until its close time.");
        stopped = {
          tag: {
            BinaryMarket: "StopMarket",
            ResolutionProposal: "StopProposal",
            DisputedProposal: "StopDispute",
            FinalResolution: "StopFinal",
          }[record.kind as string],
          value: use(record),
        };
      }
      choice = "Challenge_Expire";
      args = {
        balance: use(account(text(target.data.challenger))),
        stopped,
      };
      context = true;
      break;
    }
    case "liveOperatorAdd":
    case "liveOperatorRemove": {
      admin();
      const wallet = walletValue(),
        named = list(target.data.liveOperators),
        adding = intent.action === "liveOperatorAdd";
      if (adding && named.includes(wallet))
        throw new Error("That party is already a live operator.");
      if (!adding && !named.includes(wallet))
        throw new Error("That party is not a live operator.");
      if (adding && named.length >= 64)
        throw new Error("A deployment has at most 64 live operators.");
      choice = adding ? "LiveOperators_Add" : "LiveOperators_Remove";
      args = { admin: party, roles: policy.id, party: wallet };
      break;
    }
    case "clubPolicy":
      clubAdmin(target);
      choice = "Club_SetMarketPolicy";
      args = {
        actor: party,
        replacementPolicy:
          v.policy === "AnyMember" ? "AnyMember" : "AdminsOnly",
      };
      break;
    case "clubSetAdmin": {
      if (target.data.owner !== party)
        throw new Error("Only the club owner can change admins.");
      const member = walletValue();
      clubMember(target, member);
      if (member === target.data.owner)
        throw new Error("The owner always stays an admin.");
      if (
        v.makeAdmin === "true" &&
        !list(target.data.admins).includes(member) &&
        list(target.data.admins).length >= Number(text(target.data.adminCap))
      )
        throw new Error("This club already has the maximum number of admins.");
      choice = "Club_SetAdmin";
      args = {
        wallet: member,
        makeAdmin: v.makeAdmin === "true",
        factory: use(clubFactory(target)),
      };
      break;
    }
    case "clubRemove": {
      clubAdmin(target);
      const member = walletValue();
      clubMember(target, member);
      if (member === target.data.owner)
        throw new Error("The owner cannot be removed.");
      if (
        list(target.data.admins).includes(member) &&
        target.data.owner !== party
      )
        throw new Error("Only the owner can remove an admin.");
      choice = "Club_RemoveMember";
      args = {
        actor: party,
        wallet: member,
        factory: use(clubFactory(target)),
      };
      break;
    }
    case "clubLeave":
      clubMember(target, party);
      if (target.data.owner === party)
        throw new Error("Transfer ownership before leaving.");
      choice = "Club_Leave";
      args = { wallet: party, factory: use(clubFactory(target)) };
      break;
    case "clubNominate": {
      if (target.data.owner !== party)
        throw new Error("Only the club owner can nominate.");
      let nominee: string | null = null;
      if (typeof v.wallet === "string" && v.wallet.trim()) {
        nominee = walletValue();
        clubMember(target, nominee);
        if (nominee === party) throw new Error("Nominate another member.");
      }
      choice = "Club_Nominate";
      args = { nominee };
      break;
    }
    case "clubAcceptOwnership":
      if (target.data.pendingOwner !== party)
        throw new Error("This wallet is not the nominated owner.");
      if (
        list(target.data.admins).length >= Number(text(target.data.adminCap)) &&
        !list(target.data.admins).includes(party)
      )
        throw new Error("This club already has the maximum number of admins.");
      // Ownership moves through the registry, which keeps owned-club counts
      // and creator grants.
      root = single(catalog.contracts, "ClubRegistry");
      if (!creatorGrant(root, party))
        throw new Error("This wallet needs a club creator grant.");
      choice = "ClubRegistry_AcceptOwnership";
      args = {
        nominee: party,
        club: use(target),
        factory: use(clubFactory(target)),
      };
      break;
    case "grantCreator":
    case "revokeCreator": {
      // Any protocol admin grants or revokes. The ledger records the track;
      // the admin checks its rule first.
      admin();
      const wallet = walletValue(),
        granted = !!creatorGrant(target, wallet);
      if (intent.action === "revokeCreator") {
        if (!granted) throw new Error("This wallet has no club creator grant.");
        choice = "ClubRegistry_RevokeCreator";
        args = { admin: party, roles: policy.id, wallet };
        break;
      }
      if (granted)
        throw new Error("This wallet already has a club creator grant.");
      const track = String(v.track);
      trackLabel(track);
      choice = "ClubRegistry_GrantCreator";
      args = { admin: party, roles: policy.id, wallet, track };
      break;
    }
    case "setClubRules": {
      operator();
      const rules = clubRules(v, target);
      choice = "ClubRegistry_SetRules";
      args = { replacementRules: rules };
      break;
    }
    case "clubApplyRules": {
      operator();
      choice = "Club_ApplyRules";
      args = {
        rules: obj(single(catalog.contracts, "ClubRegistry").data.rules),
      };
      break;
    }
    case "clubSetListing": {
      if (target.data.owner !== party)
        throw new Error("Only the club owner can list the club.");
      if (target.data.kind !== "PublicClub")
        throw new Error("Only public clubs can be listed.");
      const topic = text(v.topic),
        description = typeof v.description === "string" ? v.description : "";
      if (!topic || topic.trim() !== topic || topic.length > 32)
        throw new Error("Topics need 1 to 32 characters without outer spaces.");
      if (description.length > 280)
        throw new Error("Descriptions are at most 280 characters.");
      choice = "Club_SetListing";
      args = {
        visibility:
          v.visibility === "OpenToAll" ? "OpenToAll" : "RequestToJoin",
        topic,
        description,
      };
      break;
    }
    case "clubCloseListing":
      if (target.data.owner !== party)
        throw new Error("Only the club owner can close the listing.");
      if (!target.data.listing) throw new Error("This club is not listed.");
      choice = "Club_CloseListing";
      break;
    case "clubVerifyListing":
      admin();
      if (!target.data.listing) throw new Error("This club is not listed.");
      choice = "Club_VerifyListing";
      args = {
        verifier: party,
        protocol: use(policy),
        verified: v.verified !== "false",
      };
      break;
    case "clubRequestJoin": {
      const listing = target.data.listing ? obj(target.data.listing) : null;
      if (!listing?.verifiedBy || listing.visibility !== "RequestToJoin")
        throw new Error("This club does not accept join requests.");
      if (list(target.data.members).includes(party))
        throw new Error("This wallet is already a member.");
      const note = typeof v.note === "string" ? v.note : "";
      if (note.length > 140)
        throw new Error("Notes are at most 140 characters.");
      choice = "Club_RequestJoin";
      args = { requester: party, note };
      break;
    }
    case "clubApproveRequest":
    case "clubCloseRequest": {
      const requester = walletValue();
      const pending = list(target.data.requests)
        .map(obj)
        .find((r) => r.requester === requester);
      if (!pending)
        throw new Error("There is no join request from that wallet.");
      if (intent.action === "clubApproveRequest") {
        clubAdmin(target);
        if (Date.parse(text(pending.expiresAt)) <= Date.now())
          throw new Error("This join request has expired.");
        if (
          list(target.data.members).length >=
          Number(text(target.data.memberCap))
        )
          throw new Error("This club has reached its member limit.");
        choice = "Club_ApproveRequest";
      } else {
        if (requester !== party) clubAdmin(target);
        choice = "Club_CloseRequest";
      }
      args = { actor: party, requester };
      break;
    }
    case "clubJoinOpen": {
      const listing = target.data.listing ? obj(target.data.listing) : null;
      if (!listing?.verifiedBy || listing.visibility !== "OpenToAll")
        throw new Error("This club is not open to join.");
      if (list(target.data.members).includes(party))
        throw new Error("This wallet is already a member.");
      if (
        list(target.data.members).length >= Number(text(target.data.memberCap))
      )
        throw new Error("This club has reached its member limit.");
      choice = "Club_JoinOpen";
      args = { wallet: party };
      break;
    }
    default:
      throw new Error("Unsupported Canton action.");
  }
  dependencies.add(root.id);
  // Only these fixed template/choice pairs can reach the wallet; forms cannot
  // choose an arbitrary target template, actAs, factory or transfer recipient.
  return {
    command: {
      ExerciseCommand: {
        templateId: interfaceRoot ?? templateId(d, root.kind),
        contractId: cid(root.id),
        choice,
        choiceArgument: args,
      },
    },
    context,
    ...(disclosureOnly ? { disclosureOnly } : {}),
    instrument,
    dependencies: [...dependencies],
  };
}
function resolutionOutcome(value: unknown) {
  if (!["YesWins", "NoWins", "Invalid"].includes(String(value)))
    throw new Error("Choose YES, NO or invalid.");
  return value;
}
/** UI result value: an outcome index ("0".."7") or "invalid". */
export function multiResultArg(value: unknown, outcomes: number) {
  if (value === "invalid") return { tag: "InvalidResult", value: {} };
  const index = Number(value);
  if (!Number.isInteger(index) || index < 0 || index >= outcomes)
    throw new Error("Choose one of this market's outcomes or invalid.");
  return { tag: "Winner", value: String(index) };
}
function evidence(value: unknown) {
  const e = obj(value);
  if (
    text(e.summary).length > 4096 ||
    !/^(https:\/\/.+|ar:\/\/.+)$/.test(text(e.documentUri)) ||
    !/^[a-f0-9]{64}$/.test(text(e.documentSha256))
  )
    throw new Error("Valid evidence URL and SHA-256 are required.");
  return e;
}
function marketTerms(value: unknown) {
  const t = obj(value);
  text(t.question);
  const r = obj(t.rules);
  text(r.yesCriteria);
  text(r.noCriteria);
  text(r.invalidCriteria);
  text(r.evidenceRequirements);
  evidence({
    summary: t.question,
    documentUri: r.documentUri,
    documentSha256: r.documentSha256,
  });
  text(t.closeAt);
  raw(t.priceTick);
  integer(t.quantityLot);
  integer(t.resolutionDelaySeconds);
  obj(t.collateral);
  return t;
}

/** Mirrors the standard's `mayCreate` for a JSON-encoded CreationPolicy. */
export function mayCreate(policy: unknown, party: string): boolean {
  const p = obj(policy);
  if (p.tag === "AnyParty") return true;
  if (p.tag === "AdminsOnly" || p.tag === "Allowlist")
    return list(p.value).includes(party);
  return false;
}
function invitees(value: unknown) {
  const parties = list(value).map(text);
  if (parties.length > 256 || new Set(parties).size !== parties.length)
    throw new Error("Invite lists hold at most 256 unique parties.");
  return parties;
}
/** Standard MarketTerms. Exactly YES, NO creates a binary market; any other
 * 2–8 unique labels create a multi-outcome market. */
export function standardTerms(value: unknown) {
  const t = obj(value);
  const outcomes = list(t.outcomes).map(text);
  if (
    outcomes.length < 2 ||
    outcomes.length > 8 ||
    new Set(outcomes).size !== outcomes.length ||
    outcomes.some((o) => o.trim() !== o || o.length > 64) ||
    list(t.outcomeCriteria).length !== outcomes.length
  )
    throw new Error(
      "Use 2 to 8 unique outcome labels, each with its own criterion.",
    );
  if (JSON.stringify(outcomes) === JSON.stringify(["NO", "YES"]))
    throw new Error("Binary markets list YES before NO.");
  list(t.outcomeCriteria).forEach(text);
  text(t.question);
  text(t.invalidCriteria);
  text(t.evidenceRequirements);
  evidence({
    summary: t.question,
    documentUri: t.rulesUri,
    documentSha256: t.rulesHash,
  });
  const c = obj(t.collateral);
  text(c.admin);
  text(c.id);
  if (!(Date.parse(text(t.closeAt)) > Date.now()))
    throw new Error("Trading cutoff must be in the future.");
  if (raw(t.priceTick) <= BigInt(0))
    throw new Error("Price tick must be positive.");
  if (integer(t.quantityLot) < BigInt(1))
    throw new Error("Quantity lot must be positive.");
  integer(t.resolutionDelaySeconds);
  return t;
}

/** Best-price, then lowest-acceptance-ID order of one side, as the ledger's
 * planner selects it. Example: sells at 0.40 (#2) and 0.40 (#1) pick #1. */
function bestOrder(orders: Contract[], side: string) {
  return orders
    .filter((o) => o.data.side === side)
    .sort((a, b) => {
      const priceA = raw(a.data.price),
        priceB = raw(b.data.price);
      return priceA === priceB
        ? integer(a.data.orderId) < integer(b.data.orderId)
          ? -1
          : 1
        : (side === "Buy" ? priceA > priceB : priceA < priceB)
          ? -1
          : 1;
    })[0];
}

/** The current policy contract of a restricted market (its club or invite
 * list), or null for a public market. Throws when the policy is not visible. */
export function accessPolicy(all: Contract[], market: Contract) {
  const access = market.data.access;
  if (!access) return null;
  const wanted = factoryRefKey(access);
  // Club markets: the club roster is the policy; no extra evidence.
  const club = all.find(
    (c) => c.kind === "Club" && factoryRefKey(c.data.ref) === wanted,
  );
  if (club) return club;
  return single(
    all.filter(
      (c) =>
        c.kind === "InviteListPolicy" && factoryRefKey(c.data.ref) === wanted,
    ),
    "InviteListPolicy",
  );
}

/** Mirrors the ledger's `excludes`: a club excludes parties off its roster;
 * an invite list everyone except its manager and invitees. */
export function excludedBy(policy: Contract, who: string) {
  return policy.kind === "Club"
    ? !list(policy.data.members).includes(who)
    : policy.data.manager !== who && !list(policy.data.parties).includes(who);
}

/** Club rules from a form: every limit a whole number within the contract
 * bounds (member caps up to 256, admins up to 64). */
export function clubRules(values: RecordValue, registry?: Contract) {
  const read = (name: string, max: number) => {
    const n = Number(text(values[name]));
    if (!Number.isInteger(n) || n < 1 || n > max)
      throw new Error(`Club rules: ${name} must be between 1 and ${max}.`);
    return String(n);
  };
  return {
    publicMemberCap: read("publicMemberCap", 256),
    privateMemberCap: read("privateMemberCap", 256),
    maxOwnedClubs: read("maxOwnedClubs", 1000),
    maxClubAdmins: read("maxClubAdmins", 64),
    clubShareBps: (() => {
      const n = Number(text(values.clubShareBps ?? "0"));
      if (!Number.isInteger(n) || n < 0 || n > 5000)
        throw new Error("Club rules: clubShareBps must be between 0 and 5000.");
      return String(n);
    })(),
    deposit: clubDepositRule(values, registry),
  };
}

/** The deposit rule from a rules form: empty minimums mean no rule. The
 * token is one of the registry's admitted assets (`depositAsset`, its
 * position) until a rule is set; after that the token stays and the rule
 * can't be removed, as on the ledger. Example: minimums 100 and 200. */
function clubDepositRule(values: RecordValue, registry?: Contract) {
  const current = registry
    ? depositRule(obj(registry.data.rules).deposit)
    : null;
  const entered = (name: string) =>
    typeof values[name] === "string" ? String(values[name]).trim() : "";
  const privateMinimum = entered("depositPrivateMinimum"),
    publicMinimum = entered("depositPublicMinimum");
  if (!privateMinimum && !publicMinimum) {
    if (current)
      throw new Error(
        "Club rules: the deposit rule can't be removed once set.",
      );
    return null;
  }
  const valid = (value: string) => /^\d{1,28}(?:\.\d{1,10})?$/.test(value);
  if (
    !valid(privateMinimum) ||
    !valid(publicMinimum) ||
    raw(privateMinimum) <= BigInt(0) ||
    raw(privateMinimum) > raw(publicMinimum)
  )
    throw new Error(
      "Club rules: deposit minimums must be positive, the public one at least the private one.",
    );
  let instrument = current?.instrument;
  if (!instrument) {
    const assets = registry ? list(registry.data.assets).map(obj) : [];
    const chosen = assets[Number(entered("depositAsset") || "0")];
    if (!chosen)
      throw new Error("Club rules: choose an admitted deposit token.");
    instrument = obj(chosen.instrument);
  }
  return { instrument, privateMinimum, publicMinimum };
}

/** Extra arguments for a choice that moves no tokens: no registry context. */
export const emptyExtraArgs = {
  context: { values: {} },
  meta: { values: {} },
};
