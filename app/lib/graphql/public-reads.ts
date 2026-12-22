import type { MintRow, TraderStats } from "./social";

/** A successful public read, tagged with when the indexer last answered. */
export type Snapshot<T> = { data: T; updatedAt: number; stale: boolean };

export type PublicProfileView = {
  stats: Pick<TraderStats, "profile" | "perMint"> & { wallet: string | null };
  mints: Pick<MintRow, "mint" | "symbol">[];
};

/** The shared cache only accepts fixed public GETs, without session cookies. */
export async function getPublicSnapshot<T>(
  path: string,
  signal: AbortSignal,
): Promise<Snapshot<T>> {
  const response = await fetch(`/api/indexer/public/${path}`, {
    credentials: "omit",
    signal: AbortSignal.any([signal, AbortSignal.timeout(16_000)]),
  });
  if (!response.ok) throw new Error("Indexed data service is unavailable");
  return response.json() as Promise<Snapshot<T>>;
}

export function getPublicProfile(id: string, signal: AbortSignal) {
  const query = new URLSearchParams({ id });
  return getPublicSnapshot<PublicProfileView | null>(`profile?${query}`, signal);
}
