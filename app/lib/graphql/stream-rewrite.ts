type Environment = Readonly<Record<string, string | undefined>>;

/** Vercel forwards only the live stream directly to the indexer. */
export function indexerStreamRewrites(env: Environment) {
  if (
    env.VERCEL_ENV !== "production" ||
    env.NEXT_PUBLIC_INDEXER_ENABLED !== "true" ||
    env.INDEXER_STREAM_REWRITE_DISABLED === "true"
  )
    return [];
  try {
    const base = new URL(env.INDEXER_API_URL ?? "");
    if (base.protocol !== "https:" || base.username || base.password || base.search || base.hash)
      return [];
    const destination = new URL("graphql/live", `${base.href.replace(/\/$/, "")}/`);
    return [{
      source: "/api/indexer/graphql/stream",
      // The Rust indexer's APP_ORIGIN is the canonical site. Preview and
      // alternate hosts continue to use the existing same-origin handler.
      has: [{ type: "host" as const, value: "outcomia\\.xyz" }],
      destination: destination.href,
    }];
  } catch {
    return [];
  }
}
