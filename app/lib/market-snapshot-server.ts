/** Server-side read of the public market list, so /predictions arrives with
 * its markets in the HTML instead of waiting for the wallet check and a
 * browser round trip. Server only: it uses the keyed Helius endpoint. */
import { Connection, PublicKey } from "@solana/web3.js";
import { BorshAccountsCoder, type Idl } from "@anchor-lang/core";
import outcomiaIdl from "../idl/outcomia.json";
import { chunk, MAX_KEYS_PER_LOAD } from "./batched-accounts";
import { resolveHeliusDevnetUrl, serverRpcBackupUrl } from "./rpc-config";
import type { MarketSnapshot, RawMarketRow } from "./market-snapshot";

/** A snapshot older than this is refreshed in the background. */
export const SNAPSHOT_TTL_MS = 10_000;
/** Up to this age a snapshot is still served at once (stale-while-revalidate);
 * the browser refreshes the list right after showing it either way. */
export const SNAPSHOT_MAX_STALE_MS = 5 * 60_000;
/** A slow read never holds the page: past this, the client reads as before. */
export const SNAPSHOT_TIMEOUT_MS = 2_500;
const PUBLIC_DEVNET = "https://api.devnet.solana.com";
const MARKET_ACCOUNT = "PredictionMarket";
const LIVE_ACCOUNT = "LiveMarket";

const idl = outcomiaIdl as Idl;
const coder = new BorshAccountsCoder(idl);
const programId = new PublicKey(idl.address);

let latest: MarketSnapshot | null = null;
let inflight: Promise<MarketSnapshot | null> | null = null;

function endpoints(): string[] {
  let helius: string | null = null;
  try {
    helius = resolveHeliusDevnetUrl(
      process.env.HELIUS_RPC_URL,
      process.env.HELIUS_API_KEY,
    );
  } catch {
    helius = null;
  }
  // The backup Helius key, if set, is tried before public devnet.
  const backup = serverRpcBackupUrl();
  return [helius, backup, PUBLIC_DEVNET].filter(
    (url, i, all): url is string => !!url && all.indexOf(url) === i,
  );
}

async function readFrom(url: string): Promise<MarketSnapshot> {
  const connection = new Connection(url, "confirmed");
  const filter = coder.memcmp(MARKET_ACCOUNT);
  const liveFilter = coder.memcmp(LIVE_ACCOUNT);
  const [accounts, live] = await Promise.all([
    connection.getProgramAccounts(programId, {
      commitment: "confirmed",
      filters: [{ memcmp: { offset: 0, bytes: filter.bytes as string } }],
    }),
    // Only each LiveMarket's market key, right after the discriminator.
    connection.getProgramAccounts(programId, {
      commitment: "confirmed",
      filters: [{ memcmp: { offset: 0, bytes: liveFilter.bytes as string } }],
      dataSlice: { offset: 8, length: 32 },
    }),
  ]);
  const metadataKeys = accounts.map(({ account }) => {
    const market = coder.decode<{ metadata: PublicKey }>(
      MARKET_ACCOUNT,
      account.data,
    );
    return market.metadata;
  });
  const infos = (
    await Promise.all(
      chunk(metadataKeys, MAX_KEYS_PER_LOAD).map((keys) =>
        connection.getMultipleAccountsInfo(keys, "confirmed"),
      ),
    )
  ).flat();
  const rows: RawMarketRow[] = accounts.map(({ pubkey, account }, index) => {
    const info = infos[index];
    return {
      address: pubkey.toBase58(),
      market: Buffer.from(account.data).toString("base64"),
      metadata:
        info && info.owner.equals(programId)
          ? Buffer.from(info.data).toString("base64")
          : null,
    };
  });
  return {
    at: Date.now(),
    rows,
    live: live.map(({ account }) => new PublicKey(account.data).toBase58()),
  };
}

async function readAny(): Promise<MarketSnapshot | null> {
  for (const url of endpoints()) {
    try {
      return await readFrom(url);
    } catch (error) {
      console.warn(
        "Market snapshot read failed; trying the next endpoint.",
        error instanceof Error ? error.message : error,
      );
    }
  }
  return null;
}

function withTimeout<T>(work: Promise<T>, ms: number): Promise<T | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), ms);
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        clearTimeout(timer);
        resolve(null);
      },
    );
  });
}

/** Starts one background read at a time and keeps its result when it works. */
function refresh(): Promise<MarketSnapshot | null> {
  if (!inflight)
    inflight = readAny()
      .then((result) => {
        if (result) latest = result;
        return result;
      })
      .finally(() => {
        inflight = null;
      });
  return inflight;
}

/**
 * The public market list, or null when none can be read in time. A snapshot
 * younger than SNAPSHOT_MAX_STALE_MS is returned at once, and one older than
 * SNAPSHOT_TTL_MS also starts a background refresh. Never throws: on null the
 * page loads markets in the browser exactly as before.
 */
export async function loadMarketSnapshot(
  now: number = Date.now(),
): Promise<MarketSnapshot | null> {
  const age = latest ? now - latest.at : Infinity;
  if (latest && age < SNAPSHOT_MAX_STALE_MS) {
    if (age >= SNAPSHOT_TTL_MS) void refresh();
    return latest;
  }
  return withTimeout(refresh(), SNAPSHOT_TIMEOUT_MS);
}
