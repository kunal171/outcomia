import { createHash } from "node:crypto";
import { redis } from "../redis-rest";
import type { Snapshot } from "./public-reads";

type Saved<T> = Omit<Snapshot<T>, "stale">;
type Policy<T> = {
  freshSeconds: number;
  keepSeconds: number;
  cacheable: (data: T) => boolean;
};

const MEMORY_LIMIT = 128;
const memory = new Map<string, Saved<unknown>>();
const loading = new Map<string, Promise<Saved<unknown>>>();

/** Prevent profiles, clients and deployments with different indexers from
 * sharing a snapshot, even when they point to the same Redis instance. */
function cacheKey(key: string) {
  const source = [
    process.env.VERCEL_ENV ?? "local",
    process.env.INDEXER_API_URL,
    process.env.NEXT_PUBLIC_OUTCOMIA_PROGRAM_ID,
  ].join("\n");
  const namespace = createHash("sha256").update(source).digest("hex").slice(0, 16);
  return `public-indexer:v1:${namespace}:${key}`;
}

function remember<T>(key: string, saved: Saved<T>) {
  memory.delete(key);
  memory.set(key, saved);
  if (memory.size > MEMORY_LIMIT) {
    const oldest = memory.keys().next().value;
    if (oldest) memory.delete(oldest);
  }
}

function within(saved: Saved<unknown> | undefined, seconds: number) {
  return !!saved && Date.now() - saved.updatedAt < seconds * 1000;
}

function readShared<T>(raw: unknown): Saved<T> | undefined {
  if (typeof raw !== "string") return;
  try {
    const saved = JSON.parse(raw) as Saved<T>;
    if (saved?.data !== undefined && Number.isFinite(saved.updatedAt)
      && saved.updatedAt > 0 && saved.updatedAt <= Date.now()) return saved;
  } catch {
    // A bad cache entry should not stop a live read.
  }
}

function refresh<T>(key: string, policy: Policy<T>, read: () => Promise<T>) {
  const running = loading.get(key);
  if (running) return running as Promise<Saved<T>>;

  const job = (async () => {
    const data = await read();
    const saved = { data, updatedAt: Date.now() };
    if (policy.cacheable(data)) {
      remember(key, saved);
      await redis([["SET", key, JSON.stringify(saved), "EX", policy.keepSeconds]]);
    } else {
      // A successful lookup that now returns no profile supersedes any
      // previous snapshot, even though misses are not cached.
      memory.delete(key);
      await redis([["DEL", key]]);
    }
    return saved;
  })().finally(() => loading.delete(key));

  loading.set(key, job);
  return job;
}

/** Serve the last successful response while a stale key is revalidated.
 * Only a cold cache waits for the indexer. A failed read leaves the saved
 * value and its original timestamp alone. */
export async function loadPublicSnapshot<T>(
  name: string,
  policy: Policy<T>,
  read: () => Promise<T>,
  background: (work: () => Promise<void>) => void,
): Promise<Snapshot<T>> {
  const key = cacheKey(name);
  const local = memory.get(key) as Saved<T> | undefined;
  if (local && within(local, policy.freshSeconds)) return { ...local, stale: false };

  const shared = readShared<T>((await redis([["GET", key]]))?.[0]);
  const saved = shared && (!local || shared.updatedAt >= local.updatedAt) ? shared : local;
  if (saved && within(saved, policy.keepSeconds)) {
    remember(key, saved);
    const stale = !within(saved, policy.freshSeconds);
    if (stale && !loading.has(key)) {
      background(async () => {
        const lock = await redis([["SET", `${key}:refresh`, "1", "NX", "EX", 15]]);
        if (lock?.[0] === null) return;
        await refresh(key, policy, read).catch(() => undefined);
      });
    }
    return { ...saved, stale };
  }

  return { ...await refresh(key, policy, read), stale: false };
}
