/** Batched account reads. One load per 100 keys (the /api/solana proxy and
 * getMultipleAccounts both cap a call at 100), instead of one read per key. */
import type { PublicKey } from "@solana/web3.js";

/** The most keys one getMultipleAccounts call (and the RPC proxy) accepts. */
export const MAX_KEYS_PER_LOAD = 100;

/** Just what decoding needs from an account: who owns it and its bytes. */
export interface AccountInfoLike {
  owner: { equals(other: never): boolean };
  data: Buffer;
}

type KeyLike = Pick<PublicKey, "toBase58">;

/** `items` split into consecutive groups of at most `size`, in order. */
export function chunk<T>(items: readonly T[], size: number): T[][] {
  if (!Number.isInteger(size) || size < 1)
    throw new Error("Chunk size must be at least 1");
  const groups: T[][] = [];
  for (let start = 0; start < items.length; start += size)
    groups.push(items.slice(start, start + size));
  return groups;
}

/**
 * Loads and decodes `keys` in as few calls as possible: duplicates are read
 * once, at most `size` keys go in each call, and results come back in the
 * same order as `keys`. A missing account is null. An account owned by
 * another program, or one that fails to decode, rejects the whole read, so
 * foreign or corrupt data is never shown as a market.
 */
export async function fetchDecodedMany<T, K extends KeyLike = KeyLike>(
  load: (keys: K[]) => Promise<(AccountInfoLike | null)[]>,
  decode: (data: Buffer) => T,
  owner: unknown,
  keys: readonly K[],
  size: number = MAX_KEYS_PER_LOAD,
): Promise<(T | null)[]> {
  const unique = new Map<string, K>();
  for (const key of keys) {
    const id = key.toBase58();
    if (!unique.has(id)) unique.set(id, key);
  }
  if (!unique.size) return [];
  const batches = chunk([...unique.values()], size);
  const loaded = await Promise.all(batches.map((batch) => load(batch)));
  const decoded = new Map<string, T | null>();
  batches.forEach((batch, b) => {
    batch.forEach((key, i) => {
      const id = key.toBase58();
      const info = loaded[b][i] ?? null;
      if (!info) {
        decoded.set(id, null);
        return;
      }
      if (!info.owner.equals(owner as never))
        throw new Error(`Account ${id} is not owned by the program`);
      try {
        decoded.set(id, decode(info.data));
      } catch (cause) {
        const reason = cause instanceof Error ? cause.message : String(cause);
        throw new Error(`Account ${id} could not be decoded: ${reason}`);
      }
    });
  });
  return keys.map((key) => decoded.get(key.toBase58()) ?? null);
}
