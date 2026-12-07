/** The market list as the server sends it: raw account bytes, so no BN or
 * PublicKey has to cross the server/client boundary. The client decodes it
 * with the same program coder and checks it exactly like a live read. */

/** One market and its metadata account, base64-encoded. */
export interface RawMarketRow {
  address: string;
  market: string;
  metadata: string | null;
}

/** Every listed market, read at `at` (Unix milliseconds). */
export interface MarketSnapshot {
  at: number;
  rows: RawMarketRow[];
  /** GameDay live markets, which the list leaves out by default. */
  live?: string[];
}

/** The snapshot's GameDay live markets; a missing or malformed list is empty. */
export function snapshotLiveMarkets(
  snapshot: MarketSnapshot | null | undefined,
): string[] {
  const live = snapshot?.live;
  return Array.isArray(live) && live.every((a) => typeof a === "string")
    ? live
    : [];
}

interface KeyLike {
  toBase58(): string;
  equals(other: never): boolean;
}

export interface SnapshotDecoders<K extends KeyLike, M, D> {
  toKey: (address: string) => K;
  decodeMarket: (data: Buffer) => M;
  decodeMetadata: (data: Buffer) => D & { market: KeyLike };
  /** Club markets share the account type and are never listed publicly. */
  isPublic: (address: K, market: M) => boolean;
}

export interface DecodedMarketRow<K, M, D> {
  address: K;
  market: M;
  metadata: D | null;
}

/**
 * Decodes a snapshot into list rows, sorted by address like the live read.
 * Returns null when the snapshot is missing, malformed, or any row fails its
 * checks, so the caller falls back to a normal read instead of showing
 * partial or mismatched data.
 */
export function decodeSnapshot<K extends KeyLike, M, D>(
  snapshot: MarketSnapshot | null | undefined,
  decoders: SnapshotDecoders<K, M, D>,
): DecodedMarketRow<K, M, D>[] | null {
  if (!snapshot || !Array.isArray(snapshot.rows)) return null;
  try {
    const rows = snapshot.rows.map((raw) => {
      const address = decoders.toKey(raw.address);
      const market = decoders.decodeMarket(Buffer.from(raw.market, "base64"));
      const metadata =
        raw.metadata === null
          ? null
          : decoders.decodeMetadata(Buffer.from(raw.metadata, "base64"));
      if (metadata && !metadata.market.equals(address as never))
        throw new Error("Metadata belongs to a different market");
      return { address, market, metadata };
    });
    return rows
      .filter((row) => decoders.isPublic(row.address, row.market))
      .sort((a, b) => a.address.toBase58().localeCompare(b.address.toBase58()));
  } catch {
    return null;
  }
}
