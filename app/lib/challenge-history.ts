/** One list of a wallet's challenges, from indexed history plus the open
 * accounts read from the chain (which win, since the index can lag).
 * A cancel by the creator is a withdrawal; a cancel by anyone else can only
 * happen after the market stopped trading, so the challenge expired. */
export type ChallengeStatus = "open" | "expired" | "accepted" | "withdrawn";

export interface ChallengeEntry {
  address: string;
  market: string;
  creator: string;
  /** The invited wallet, or the one-time key of a link invite. */
  invitee: string | null;
  acceptor: string | null;
  role: "sent" | "received";
  outcome: "yes" | "no" | null;
  /** Collateral atoms per contract, and contracts. */
  price: string | null;
  quantity: string | null;
  challengeId: string | null;
  status: ChallengeStatus;
  createdAt: number | null;
  closedAt: number | null;
  signature: string | null;
  /** Gone from the chain but not yet indexed as closed: the caller reads
   * how it ended from the chain. */
  pending?: boolean;
}

export interface HistoryEvent {
  challenge: string;
  instruction: string;
  signature: string;
  blockTime: string | null;
  arguments: Record<string, unknown>;
  accounts: Record<string, string>;
}

export interface OpenChallenge {
  address: string;
  market: string;
  creator: string;
  invitee: string;
  outcome: "yes" | "no";
  price: string;
  quantity: string;
  challengeId: string;
  createdAt: number;
}

const text = (v: unknown) =>
  v === null || v === undefined
    ? null
    : typeof v === "object"
      ? null
      : String(v);
/** `{ yes: {} }`, `{ Yes: {} }` or `"Yes"` → "yes". */
export function outcomeOf(v: unknown): "yes" | "no" | null {
  const key =
    typeof v === "string"
      ? v
      : v && typeof v === "object"
        ? Object.keys(v as object)[0]
        : null;
  const lower = key?.toLowerCase();
  return lower === "yes" || lower === "no" ? lower : null;
}

export function buildChallengeHistory(
  wallet: string,
  events: HistoryEvent[],
  open: OpenChallenge[],
  /** Unix seconds each market stops trading, when known. */
  closeOf: (market: string) => number | null,
  now: number,
): ChallengeEntry[] {
  const byAddress = new Map<string, ChallengeEntry>();
  const entry = (address: string) => {
    let e = byAddress.get(address);
    if (!e) {
      e = {
        address,
        market: "",
        creator: "",
        invitee: null,
        acceptor: null,
        role: "received",
        outcome: null,
        price: null,
        quantity: null,
        challengeId: null,
        status: "open",
        createdAt: null,
        closedAt: null,
        signature: null,
      };
      byAddress.set(address, e);
    }
    return e;
  };
  for (const ev of events) {
    const e = entry(ev.challenge);
    const time = ev.blockTime ? Number(ev.blockTime) : null;
    e.market ||= ev.accounts.market ?? "";
    e.creator ||= ev.accounts.creator ?? "";
    if (ev.instruction === "create_challenge") {
      e.invitee = text(ev.arguments.invitee);
      e.outcome = outcomeOf(ev.arguments.outcome);
      e.price = text(ev.arguments.price);
      e.quantity = text(ev.arguments.quantity);
      e.challengeId = text(
        ev.arguments.challenge_id ?? ev.arguments.challengeId,
      );
      e.createdAt = time;
      e.signature = ev.signature;
    } else if (ev.instruction === "accept_challenge") {
      e.status = "accepted";
      e.acceptor = ev.accounts.acceptor ?? null;
      e.closedAt = time;
    } else if (ev.instruction === "cancel_challenge") {
      e.status = ev.accounts.signer === e.creator ? "withdrawn" : "expired";
      e.closedAt = time;
    }
  }
  // Open accounts are current; they also cover anything not indexed yet.
  for (const o of open) {
    const e = entry(o.address);
    Object.assign(e, {
      market: o.market,
      creator: o.creator,
      invitee: o.invitee,
      outcome: o.outcome,
      price: o.price,
      quantity: o.quantity,
      challengeId: o.challengeId,
      createdAt: e.createdAt ?? o.createdAt,
      status: "open",
      closedAt: null,
    });
  }
  const openSet = new Set(open.map((o) => o.address));
  const list = [...byAddress.values()];
  for (const e of list)
    // Indexed as open but gone from the chain: closed moments ago and not
    // indexed yet.
    if (e.status === "open" && !openSet.has(e.address)) e.pending = true;
  for (const e of list) {
    e.role = e.creator === wallet ? "sent" : "received";
    if (e.status === "open" && !e.pending) {
      const close = closeOf(e.market);
      if (close !== null && close <= now) e.status = "expired";
    }
  }
  return list.sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
}
