/** JSON Ledger API boundary. Financial values remain decimal/Int64 strings;
 * no browser number participates in a command or a payout calculation. */
export type RecordValue = Record<string, unknown>;
export const templates = {
  Protocol: "Outcomia.Binary:Protocol",
  BinaryMarket: "Outcomia.Binary:BinaryMarket",
  AssetAdmission: "Outcomia.Assets:AssetAdmission",
  VaultAuthority: "Outcomia.Custody:VaultAuthority",
  AssetBalance: "Outcomia.Custody:AssetBalance",
  PositionRegistry: "Outcomia.Positions:PositionRegistry",
  MarketReserve: "Outcomia.Positions:MarketReserve",
  SettledReserve: "Outcomia.Positions:SettledReserve",
  PositionLot: "Outcomia.Positions:PositionLot",
  OrderRegistry: "Outcomia.Orders:OrderRegistry",
  OrderBook: "Outcomia.Orders:OrderBook",
  LimitOrder: "Outcomia.Orders:LimitOrder",
  ResolutionProposal: "Outcomia.Resolution:ResolutionProposal",
  FinalResolution: "Outcomia.Resolution:FinalResolution",
  OutcomiaMarketFactory: "Outcomia.Factory:OutcomiaMarketFactory",
  InviteListPolicy: "Outcomia.Factory:InviteListPolicy",
  ClubRegistry: "Outcomia.Clubs:ClubRegistry",
  Club: "Outcomia.Clubs:Club",
  ClubDeposit: "Outcomia.ClubDeposits:ClubDeposit",
  MultiMarket: "Outcomia.MultiOutcome:MultiMarket",
  MultiReserve: "Outcomia.MultiOutcome:MultiReserve",
  MultiSettledReserve: "Outcomia.MultiOutcome:MultiSettledReserve",
  MultiLot: "Outcomia.MultiOutcome:MultiLot",
  MultiProposal: "Outcomia.MultiOutcome:MultiProposal",
  MultiFinal: "Outcomia.MultiOutcome:MultiFinal",
  DisputedMultiProposal: "Outcomia.MultiOutcome:DisputedMultiProposal",
  MultiBook: "Outcomia.MultiOrders:MultiBook",
  MultiOrder: "Outcomia.MultiOrders:MultiOrder",
  MultiTradeFill: "Outcomia.MultiOrders:MultiTradeFill",
  MultiFullSetFill: "Outcomia.MultiOrders:MultiFullSetFill",
  DisputeSettings: "Outcomia.DisputeSettings:DisputeSettings",
  DisputedProposal: "Outcomia.Resolution:DisputedProposal",
  BondEscrow: "Outcomia.Custody:BondEscrow",
  BondForfeit: "Outcomia.Custody:BondForfeit",
  LiveOperators: "Outcomia.Live:LiveOperators",
  Challenge: "Outcomia.Positions:Challenge",
  ChallengeResult: "Outcomia.Positions:ChallengeResult",
} as const;
/** Interfaces of the open market-factory standard (separate package). */
export const interfaces = {
  MarketFactory: "Canton.MarketFactory:MarketFactory",
} as const;
export type Kind = keyof typeof templates;
export type Contract = {
  id: string;
  templateId: string;
  kind: Kind;
  data: RecordValue;
  blob?: string;
  synchronizerId?: string;
};
export type Deployment = {
  network: string;
  packageId: string;
  /** Package of the open market-factory standard (interface choices). */
  factoryPackageId?: string;
  operator: string;
  vault: string;
  namespace: string;
  synchronizerId: string;
  trading: boolean;
  /** The selected package provides private ChallengeResult receipts. */
  challengeHistory?: boolean;
};
/** Public trade history without parties: one row per fill receipt. */
export type Fill = {
  market: string;
  kind: "trade" | "set";
  /** Outcome index (trades) or side (full sets: Buy mints, Sell merges). */
  outcome?: string;
  side?: string;
  price?: string;
  quantity: string;
  executedAt: string;
};
export type Catalog = {
  deployment: Deployment;
  contracts: Contract[];
  fills?: Fill[];
  quotes: {
    market: string;
    side: string;
    outcome: string;
    price: string;
    quantity: string;
    orderId: string;
  }[];
};
export const publicKinds: Kind[] = [
  "Protocol",
  "BinaryMarket",
  "AssetAdmission",
  "VaultAuthority",
  "PositionRegistry",
  "MarketReserve",
  "SettledReserve",
  "OrderRegistry",
  "OrderBook",
  "ResolutionProposal",
  "FinalResolution",
  "OutcomiaMarketFactory",
  "ClubRegistry",
  "ClubDeposit",
  "MultiMarket",
  "MultiReserve",
  "MultiSettledReserve",
  "MultiProposal",
  "DisputedMultiProposal",
  "MultiFinal",
  "MultiBook",
  "DisputeSettings",
  "DisputedProposal",
  "BondEscrow",
  "LiveOperators",
];
/** Market-level records of a multi-outcome market (2–8 named outcomes). */
export const multiKinds: Kind[] = [
  "MultiMarket",
  "MultiReserve",
  "MultiSettledReserve",
  "MultiLot",
  "MultiProposal",
  "DisputedMultiProposal",
  "MultiFinal",
  "MultiBook",
  "MultiOrder",
];
export function isMulti(c: Contract): boolean {
  return multiKinds.includes(c.kind);
}
/** Final and disputed records hold their proposal; every other record is
 * its own. */
export function finalRecord(c: Contract): RecordValue {
  return c.kind === "FinalResolution" ||
    c.kind === "MultiFinal" ||
    c.kind === "DisputedProposal" ||
    c.kind === "DisputedMultiProposal"
    ? obj(c.data.proposal)
    : c.data;
}
/** The outcome a binary result pays: a dispute's ruling or expiry replaces
 * the proposed outcome. Example: YES proposed, overturned to NO → "NoWins". */
export function resultOutcome(c: Contract): string {
  const dispute =
    c.kind === "FinalResolution" && c.data.dispute ? obj(c.data.dispute) : null;
  return String(dispute ? dispute.outcome : finalRecord(c).outcome);
}
/** A dispute ruling as the ledger encodes it: Uphold, RuleInvalid, or
 * Overturn with the replacement outcome. */
export function disputeRuling(value: unknown, outcome?: unknown) {
  if (value === "Uphold" || value === "RuleInvalid")
    return { tag: value, value: {} };
  if (value === "Overturn" && (outcome === "YesWins" || outcome === "NoWins"))
    return { tag: "Overturn", value: outcome };
  throw new Error("Choose uphold, overturn to YES or NO, or invalid.");
}
/** A multi-outcome result: `Winner` with a zero-based index, or invalid. */
export function multiResult(value: unknown): { winner: number | null } {
  const r = obj(value);
  if (r.tag === "InvalidResult") return { winner: null };
  if (r.tag !== "Winner") throw new Error("Invalid multi-outcome result.");
  return { winner: Number(integer(r.value)) };
}
/** How long after its resolution time a market with no proposal waits before
 * an admin may void it: 60 days, as on Solana. */
export const strandedSeconds = 5184000;
/** When a market with no proposal can be voided, in milliseconds: 60 days
 * after the latest of its close, earliest resolution and fallback start.
 * Example: closes 1 Jan 2027, fallback from 2 Jan → voidable from 3 Mar. */
export function strandedAt(terms: RecordValue): number {
  const close = Date.parse(text(terms.closeAt)),
    earliest = Date.parse(text(terms.earliestResolutionAt ?? terms.closeAt)),
    fallback = terms.fallback
      ? Date.parse(text(obj(terms.fallback).availableAt))
      : close;
  return Math.max(close, earliest, fallback) + strandedSeconds * 1000;
}
/** True for a final record an admin created by voiding a stranded market. */
export function voided(c: Contract): boolean {
  return (
    (c.kind === "FinalResolution" || c.kind === "MultiFinal") &&
    c.data.voidedBy != null
  );
}
/** Unsettled market numbers of a club factory (`OutcomiaMarketFactory.live`):
 * a club market stays live from creation until it is settled. Other
 * factories keep the list empty. Example: ["1", "3"]. */
export function liveMarkets(factory: Contract): string[] {
  return list(factory.data.live).map((n) => integer(n).toString());
}
/** Longest review delay and dispute window of a GameDay live market: 15
 * minutes, so its result pays out 15 minutes after it is proposed. */
export const liveSeconds = 900;
/** A GameDay live market's fixture (its match ID in the live feed and the
 * admin who registered it), or null for other markets. Proposals, disputes
 * and final results keep it. Example: { fixtureId: "1035023", registeredBy:
 * "alice" }. */
export function liveFixture(
  c: Contract,
): { fixtureId: string; registeredBy: string } | null {
  return fixtureOf(finalRecord(c));
}
function fixtureOf(record: RecordValue) {
  if (record.live == null) return null;
  const f = obj(record.live),
    id = integer(f.fixtureId);
  if (id <= BigInt(0)) throw new Error("Invalid live fixture.");
  return { fixtureId: id.toString(), registeredBy: text(f.registeredBy) };
}
/** The parties protocol admins named to run GameDay live markets, usually
 * a match-feed bot. Empty before the operator creates the list. */
export function liveOperators(contracts: Contract[]): string[] {
  const desk = contracts.filter((c) => c.kind === "LiveOperators");
  return desk.length === 1 ? list(desk[0].data.liveOperators).map(text) : [];
}
/** True when a final result still owes the club a penalty (from a dispute
 * of a club market). Such a market cannot be settled. */
export function clubPenaltyDue(final: Contract): boolean {
  return (
    !!final.data.dispute && obj(final.data.dispute).clubPenaltyDue === true
  );
}
/** The result a multi-outcome record pays: a dispute's ruling or expiry
 * replaces the proposed result. Example: Blue proposed, overturned to Red. */
export function finalMultiResult(c: Contract): { winner: number | null } {
  const dispute =
    c.kind === "MultiFinal" && c.data.dispute ? obj(c.data.dispute) : null;
  return multiResult(dispute ? dispute.result : finalRecord(c).result);
}
/** A multi-outcome ruling as the ledger encodes it: MultiUphold,
 * MultiRuleInvalid, or MultiOverturn with a zero-based outcome index. */
export function multiDisputeRuling(value: unknown, outcomes: number) {
  if (value === "MultiUphold" || value === "MultiRuleInvalid")
    return { tag: value, value: {} };
  const index = Number(value);
  if (Number.isInteger(index) && index >= 0 && index < outcomes)
    return { tag: "MultiOverturn", value: String(index) };
  throw new Error("Choose uphold, another outcome, or invalid.");
}
export function obj(value: unknown): RecordValue {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Invalid ledger record.");
  return value as RecordValue;
}
export function text(value: unknown): string {
  if (typeof value !== "string" || !value.trim() || value.length > 16384)
    throw new Error("Invalid ledger text.");
  return value;
}
export function list(value: unknown): unknown[] {
  if (!Array.isArray(value) || value.length > 4096)
    throw new Error("Invalid ledger list.");
  return value;
}
export function cid(value: unknown): string {
  const v = text(value);
  if (v.length > 512 || /\s/.test(v)) throw new Error("Invalid contract ID.");
  return v;
}
export const scale = BigInt("10000000000");
export function raw(value: unknown): bigint {
  const v = text(value);
  if (!/^\d{1,28}(?:\.\d{1,10})?$/.test(v))
    throw new Error(
      "Use an exact nonnegative amount with at most 10 decimals.",
    );
  const [whole, fraction = ""] = v.split(".");
  return BigInt(whole) * scale + BigInt(fraction.padEnd(10, "0"));
}
export function amount(value: bigint): string {
  const f = (value % scale).toString().padStart(10, "0").replace(/0+$/, "");
  return `${value / scale}${f ? `.${f}` : ""}`;
}
export function integer(value: unknown): bigint {
  const v = text(value);
  if (!/^\d+$/.test(v) || BigInt(v) > BigInt("9223372036854775807"))
    throw new Error("Invalid whole-contract quantity.");
  return BigInt(v);
}
/** Market identity, including the issuing factory scope: protocol-root market
 * #1 and a factory's market #1 are different markets. Markets carry the scope
 * as `factory`; reserves, books, orders and proposals carry it as `key.scope`. */
export function marketKey(data: RecordValue): string {
  const k = obj(data.key ?? data);
  const scope = data.key ? k.scope : data.factory;
  return JSON.stringify([
    text(k.operator),
    text(k.protocolName),
    integer(k.marketId).toString(),
    scope ? factoryRefKey(scope) : null,
  ]);
}
/** Stable text form of a standard FactoryRef or PolicyRef. */
export function factoryRefKey(value: unknown): string {
  const r = obj(value);
  return JSON.stringify([
    text(r.operator),
    text(r.namespace),
    text(r.factoryId ?? r.policyId),
  ]);
}
/** True when a market record was issued by a club factory (creation policy
 * `ByPolicy`). Protocol-root markets and other factories are not club markets. */
export function clubScoped(
  contracts: Contract[],
  record: RecordValue,
): boolean {
  const scope = record.key ? obj(record.key).scope : record.factory;
  if (!scope) return false;
  const wanted = factoryRefKey(scope);
  const factory = contracts.find(
    (c) =>
      c.kind === "OutcomiaMarketFactory" &&
      factoryRefKey(c.data.ref) === wanted,
  );
  return !!factory && obj(factory.data.policy).tag === "ByPolicy";
}
export function namespace(data: RecordValue): RecordValue {
  return obj(data.key ?? data);
}
export function belongs(data: RecordValue, deployment: Deployment): boolean {
  const k = namespace(data);
  return (
    k.operator === deployment.operator &&
    k.protocolName === deployment.namespace &&
    (data.vault === undefined || data.vault === deployment.vault)
  );
}
export function interfaceId(
  d: Deployment,
  name: keyof typeof interfaces,
): string {
  if (!d.factoryPackageId)
    throw new Error("Market factory package is not configured.");
  return `${d.factoryPackageId}:${interfaces[name]}`;
}
export function templateId(d: Deployment, kind: Kind): string {
  return `${d.packageId}:${templates[kind]}`;
}
export function disclosure(c: Contract) {
  if (!c.blob)
    throw new Error("Missing contract disclosure. Refresh the market.");
  return {
    templateId: c.templateId,
    contractId: c.id,
    createdEventBlob: c.blob,
    ...(c.synchronizerId ? { synchronizerId: c.synchronizerId } : {}),
  };
}
/** Decode only active contracts from the documented v2/Console ACS envelopes.
 * Unknown response shapes are errors, never successful empty account lists. */
export function decodeContracts(value: unknown, d: Deployment): Contract[] {
  const rows = Array.isArray(value) ? value : list(obj(value).items);
  const result: Contract[] = [],
    seen = new Set<string>();
  for (const row of rows) {
    const item = obj(row);
    const entry = item.contractEntry ? obj(item.contractEntry) : item;
    const active = entry.JsActiveContract
      ? obj(entry.JsActiveContract)
      : entry.activeContract
        ? obj(entry.activeContract)
        : entry;
    const e = obj(active.createdEvent);
    const id = cid(e.contractId),
      tid = text(e.templateId);
    const kind = (Object.keys(templates) as Kind[]).find(
      (k) => templateId(d, k) === tid,
    );
    if (!kind || (kind === "ChallengeResult" && !d.challengeHistory)) continue;
    if (seen.has(id)) throw new Error("Duplicate contract in ledger snapshot.");
    seen.add(id);
    const data = obj(e.createArgument);
    const identity =
      kind === "FinalResolution" ||
      kind === "MultiFinal" ||
      kind === "DisputedProposal" ||
      kind === "DisputedMultiProposal"
        ? obj(data.proposal)
        : kind === "InviteListPolicy" || kind === "Club"
          ? { operator: data.operator, protocolName: obj(data.ref).namespace }
          : data;
    if (
      kind === "AssetAdmission"
        ? data.operator !== d.operator
        : !belongs(identity, d)
    )
      continue;
    if (kind === "BinaryMarket" || kind === "ResolutionProposal")
      text(obj(data.terms).question);
    if (kind === "ResolutionProposal") text(data.disputeEndsAt);
    if (
      kind === "BinaryMarket" ||
      kind === "ResolutionProposal" ||
      kind === "DisputedProposal" ||
      kind === "FinalResolution"
    )
      fixtureOf(identity);
    if (kind === "LiveOperators") {
      const parties = list(data.liveOperators).map(text);
      if (parties.length > 64 || new Set(parties).size !== parties.length)
        throw new Error("Invalid live operators.");
    }
    if (kind === "DisputedProposal") {
      text(obj(obj(data.proposal).terms).question);
      text(data.disputer);
      raw(data.bondAmount);
      text(data.ruleBy);
      text(data.expiresAt);
    }
    if (kind === "FinalResolution" && data.dispute) {
      const r = obj(data.dispute);
      text(r.disputer);
      if (!["YesWins", "NoWins", "Invalid"].includes(String(r.outcome)))
        throw new Error("Invalid final outcome.");
    }
    if (kind === "DisputeSettings") {
      integer(data.publicWindowSeconds);
      integer(data.factoryWindowSeconds);
      integer(data.bondUnits);
      integer(data.rulingSeconds);
      integer(data.extensionSeconds);
      text(data.treasury);
    }
    if (kind === "BondEscrow" || kind === "BondForfeit") {
      text(kind === "BondEscrow" ? data.owner : data.beneficiary);
      raw(data.amount);
      obj(data.instrument);
    }
    if (kind === "MultiMarket" || kind === "MultiProposal") {
      const t = obj(data.terms);
      text(t.question);
      const n = list(t.outcomes).map(text).length;
      if (n < 2 || n > 8 || list(t.outcomeCriteria).length !== n)
        throw new Error("Invalid multi-outcome terms.");
    }
    if (kind === "MultiProposal") {
      multiResult(data.result);
      text(data.disputeEndsAt);
    }
    if (kind === "DisputedMultiProposal") {
      const proposal = obj(data.proposal);
      text(obj(proposal.terms).question);
      multiResult(proposal.result);
      text(data.disputer);
      raw(data.bondAmount);
      text(data.ruleBy);
      text(data.expiresAt);
    }
    if (kind === "MultiFinal" && data.dispute) {
      const r = obj(data.dispute);
      text(r.disputer);
      multiResult(r.result);
    }
    if (
      (kind === "FinalResolution" || kind === "MultiFinal") &&
      data.voidedBy != null
    ) {
      text(data.voidedBy);
      const p = obj(data.proposal);
      if (
        data.dispute ||
        (kind === "MultiFinal"
          ? multiResult(p.result).winner !== null
          : p.outcome !== "Invalid")
      )
        throw new Error("Invalid voided market.");
    }
    if (kind === "MultiSettledReserve") {
      multiResult(data.result);
      list(data.outstanding).forEach(integer);
    }
    if (kind === "MultiOrder") {
      text(data.owner);
      raw(data.price);
      integer(data.quantity);
      integer(data.outcome);
      if (!["Buy", "Sell"].includes(String(data.side)))
        throw new Error("Invalid order side.");
    }
    if (kind === "MultiLot") {
      text(data.owner);
      const counts = list(data.counts).map(integer);
      if (counts.length < 2 || counts.length > 8)
        throw new Error("Invalid multi-outcome position.");
    }
    if (kind === "AssetBalance") {
      text(data.owner);
      raw(data.available);
    }
    if (kind === "PositionLot") {
      text(data.owner);
      integer(data.yes);
      integer(data.no);
    }
    if (kind === "Challenge" || kind === "ChallengeResult") {
      // Both shapes carry the same exact stake terms. Only a receipt has a
      // terminal disposition, so timing alone cannot imply a refund.
      text(data.invitee);
      if (kind === "Challenge") text(data.closeAt);
      else {
        cid(data.challengeId);
        const created = Date.parse(text(data.createdAt));
        const closed = Date.parse(text(data.closedAt));
        if (
          !Number.isFinite(created) ||
          !Number.isFinite(closed) ||
          closed < created ||
          !["Accepted", "Withdrawn", "Expired"].includes(String(data.disposition))
        )
          throw new Error("Invalid challenge result.");
      }
      const price = raw(data.price);
      const quantity = integer(data.quantity);
      if (
        text(data.challenger) === data.invitee ||
        !["Yes", "No"].includes(String(data.outcome)) ||
        price <= BigInt(0) ||
        price >= scale ||
        quantity === BigInt(0) ||
        price * quantity !== raw(data.stake)
      )
        throw new Error("Invalid challenge.");
    }
    if (kind === "LimitOrder") {
      text(data.owner);
      raw(data.price);
      integer(data.quantity);
      if (
        !["Buy", "Sell"].includes(String(data.side)) ||
        !["Yes", "No"].includes(String(data.outcome))
      )
        throw new Error("Invalid order side or outcome.");
    }
    if (
      kind === "SettledReserve" &&
      !["YesWins", "NoWins", "Invalid"].includes(String(data.outcome))
    )
      throw new Error("Invalid final outcome.");
    if (kind === "OutcomiaMarketFactory") {
      list(data.admins).forEach(text);
      integer(data.nextNumber);
      factoryRefKey(data.ref);
      list(data.live).forEach(integer);
    }
    if (kind === "InviteListPolicy") {
      text(data.manager);
      list(data.parties).forEach(text);
      factoryRefKey(data.ref);
    }
    if (kind === "Club") {
      text(data.name);
      text(data.owner);
      list(data.admins).forEach(text);
      list(data.members).forEach(text);
      list(data.invitations).forEach((i) => text(obj(i).invitee));
      list(data.requests).forEach((r) => text(obj(r).requester));
      factoryRefKey(data.ref);
      factoryRefKey(data.factoryRef);
      if (!["PrivateClub", "PublicClub"].includes(String(data.kind)))
        throw new Error("Invalid club type.");
      integer(data.memberCap);
      integer(data.adminCap);
      trackLabel(data.creatorTrack);
      depositRule(data.depositRule);
      depositState(data.deposit);
    }
    if (kind === "ClubDeposit") {
      factoryRefKey(data.club);
      text(obj(data.instrument).admin);
      text(obj(data.instrument).id);
      raw(data.amount);
    }
    if (kind === "ClubRegistry") {
      const r = obj(data.rules);
      integer(r.publicMemberCap);
      integer(r.privateMemberCap);
      integer(r.maxOwnedClubs);
      integer(r.maxClubAdmins);
      depositRule(r.deposit);
      list(data.owned);
      list(data.creators).forEach((entry) => {
        const [wallet, grant] = list(entry);
        text(wallet);
        trackLabel(obj(grant).track);
        text(obj(grant).grantedBy);
        text(obj(grant).grantedAt);
      });
    }
    if (kind === "Protocol") {
      list(data.admins).forEach(text);
      integer(data.feeRevision);
      integer(data.takerFeeBps);
    }
    result.push({
      id,
      templateId: tid,
      kind,
      data,
      ...(typeof e.createdEventBlob === "string" && e.createdEventBlob
        ? { blob: e.createdEventBlob }
        : {}),
      ...(typeof (active.synchronizerId ?? item.synchronizerId) === "string"
        ? {
            synchronizerId: String(
              active.synchronizerId ?? item.synchronizerId,
            ),
          }
        : {}),
    });
  }
  return result;
}
export function single(contracts: Contract[], kind: Kind): Contract {
  const rows = contracts.filter((c) => c.kind === kind);
  if (rows.length !== 1)
    throw new Error(
      `Expected one current ${kind}. Refresh or check deployment roots.`,
    );
  return rows[0];
}
export function sameMarket(c: Contract, key: string): boolean {
  try {
    return marketKey(finalRecord(c)) === key;
  } catch {
    return false;
  }
}
/** Complete-set liquidity as the other outcome's book sees it: a NO buy at q
 * acts as a YES sell at 1 − q (two buys mint a pair), and a NO sell at q as a
 * YES buy at 1 − q (two sells merge one). `via` names the resting outcome.
 * Example: NO buy 0.4 × 5 → YES sell 0.6 × 5 via NO.
 */
export function impliedQuotes(quotes: Catalog["quotes"]) {
  return quotes.map((q) => ({
    ...q,
    outcome: q.outcome === "Yes" ? "No" : "Yes",
    side: q.side === "Buy" ? "Sell" : "Buy",
    price: amount(scale - raw(q.price)),
    via: q.outcome,
  }));
}
/** Exact maximum funding, not a promise that the order fills at its limit.
 * Example: 3 contracts at 0.40 and 25 bps with 6-decimal collateral need 1.203.
 * Fees round down once to the collateral quantum, matching the ledger policy.
 */
export function orderQuote(
  price: string,
  quantity: string,
  tick: string,
  lot: string,
  bps: string,
  decimals: string,
) {
  const p = raw(price),
    q = integer(quantity),
    rate = integer(bps),
    precision = integer(decimals);
  if (
    p <= BigInt(0) ||
    p >= scale ||
    q <= BigInt(0) ||
    raw(tick) <= BigInt(0) ||
    integer(lot) <= BigInt(0) ||
    p % raw(tick) !== BigInt(0) ||
    q % integer(lot) !== BigInt(0) ||
    rate > BigInt(1000) ||
    precision > BigInt(10)
  )
    throw new Error(
      "Price or quantity does not match this market's increments.",
    );
  const gross = p * q,
    unit = BigInt(10) ** (BigInt(10) - precision);
  if (gross % unit !== BigInt(0))
    throw new Error("Order amount cannot settle in this asset.");
  const fee = ((gross * rate) / BigInt(10000) / unit) * unit;
  return { gross: amount(gross), fee: amount(fee), debit: amount(gross + fee) };
}

/** Both sides of a direct challenge for `party`, in collateral units. The
 * challenger staked price × quantity; the invitee pays the rest of one unit
 * per contract. No fee. Example: YES at 0.6 × 3 → challenger 1.8, invitee
 * 1.2, winner takes 3. */
export function challengeSides(c: Contract, party: string | undefined) {
  const stake = raw(c.data.stake),
    total = integer(c.data.quantity) * scale,
    sent = c.data.challenger === party,
    side = text(c.data.outcome);
  return {
    sent,
    other: text(sent ? c.data.invitee : c.data.challenger),
    outcome: sent ? side : side === "Yes" ? "No" : "Yes",
    mine: amount(sent ? stake : total - stake),
    theirs: amount(sent ? total - stake : stake),
    payout: amount(total),
  };
}
/** Preflight of a new challenge: the challenger's stake (price × quantity),
 * the invitee's part and what the winner takes. Errors as `orderQuote`. */
export function challengeQuote(
  price: string,
  quantity: string,
  tick: string,
  lot: string,
  decimals: string,
) {
  const { gross } = orderQuote(price, quantity, tick, lot, "0", decimals),
    total = integer(quantity) * scale;
  return {
    mine: gross,
    theirs: amount(total - raw(gross)),
    payout: amount(total),
  };
}
export function sameInstrument(a: unknown, b: unknown): boolean {
  const left = obj(a),
    right = obj(b);
  return left.admin === right.admin && left.id === right.id;
}
/** UI timing is a preflight hint. Ledger choices remain authoritative. */
export function resolverEligible(
  data: RecordValue,
  party: string,
  now = Date.now(),
): boolean {
  const terms = obj(data.terms),
    earliest = Date.parse(text(terms.earliestResolutionAt ?? terms.closeAt));
  if (now < earliest) return false;
  const fallback = terms.fallback ? obj(terms.fallback) : null;
  if (party === data.creator)
    return !fallback || now < Date.parse(text(fallback.availableAt));
  return (
    !!fallback &&
    party === fallback.resolver &&
    now >= Date.parse(text(fallback.availableAt)) &&
    (!fallback.deadlineAt || now < Date.parse(text(fallback.deadlineAt)))
  );
}

/** How a wallet qualified to open clubs (`ClubCreatorTrack`), with the
 * labels the Solana club pages use. */
export const clubCreatorTracks = [
  ["Leaderboard", "Leaderboard"],
  ["Official", "Official"],
  ["ActiveMember", "Active member"],
  ["Forecaster", "Forecaster"],
  ["GraduatedMember", "Graduated member"],
  ["Vouched", "Vouched"],
  ["Creator", "Creator"],
  ["Stake", "Stake"],
  ["Event", "Event"],
] as const;
/** The label of a ledger track. Example: "ActiveMember" → "Active member". */
export function trackLabel(value: unknown): string {
  const row = clubCreatorTracks.find(([track]) => track === value);
  if (!row) throw new Error("Invalid club creator track.");
  return row[1];
}
/** A wallet's club creator grant in the registry (`ClubRegistry.creators`,
 * a Daml map encoded as [wallet, grant] pairs), or null without one. */
export function creatorGrant(
  registry: Contract | undefined,
  party?: string,
): RecordValue | null {
  if (!registry || !party) return null;
  const entry = list(registry.data.creators)
    .map(list)
    .find((e) => e[0] === party);
  return entry ? obj(entry[1]) : null;
}
/** A public club with a listing. The app's catalog discloses these (and
 * never private clubs) so wallets can discover them and protocol admins can
 * review pending listings. */
export function isListedClub(c: Contract) {
  return c.kind === "Club" && c.data.kind === "PublicClub" && !!c.data.listing;
}
/** A listed club a protocol admin has verified: shown in discovery. */
export function isVerifiedListing(c: Contract) {
  return isListedClub(c) && !!obj(c.data.listing).verifiedBy;
}

/** A club security deposit rule (`ClubDepositRule`): one token and a
 * minimum per club type, as exact decimal text. Null when none is set.
 * Example: { instrument: { admin, id: "USDC" }, privateMinimum: "100",
 * publicMinimum: "200" }. */
export function depositRule(value: unknown): {
  instrument: RecordValue;
  privateMinimum: string;
  publicMinimum: string;
} | null {
  if (value == null) return null;
  const r = obj(value),
    instrument = obj(r.instrument);
  text(instrument.admin);
  text(instrument.id);
  if (
    raw(r.privateMinimum) <= BigInt(0) ||
    raw(r.privateMinimum) > raw(r.publicMinimum)
  )
    throw new Error("Invalid club deposit rule.");
  return {
    instrument,
    privateMinimum: text(r.privateMinimum),
    publicMinimum: text(r.publicMinimum),
  };
}
/** A club's deposit escrow and the amount it holds, or null before the
 * owner opens one (`Club.deposit`). */
export function clubDeposit(
  club: Contract,
): { escrow: string; amount: string } | null {
  return depositState(club.data.deposit);
}
function depositState(value: unknown) {
  if (value == null) return null;
  const state = obj(value);
  raw(state.amount);
  return { escrow: cid(state.escrow), amount: text(state.amount) };
}
/** The deposit a club of its current type needs to create markets, from
 * the club's copy of the rule; null when no rule applies to the club. */
export function depositMinimum(club: Contract): string | null {
  const rule = depositRule(club.data.depositRule);
  if (!rule) return null;
  return club.data.kind === "PublicClub"
    ? rule.publicMinimum
    : rule.privateMinimum;
}
/** True when a deposit rule applies to the club and its deposit is below
 * the minimum for its type: the club creates no markets until topped up.
 * Example: a private club holding 60 with a minimum of 100. */
export function depositShort(club: Contract): boolean {
  const minimum = depositMinimum(club);
  if (minimum === null) return false;
  return raw(clubDeposit(club)?.amount ?? "0") < raw(minimum);
}
