/** Server side of GameDay's match list: which matches to show (pre-match
 * markets linked in MATCH_MARKETS, and matches with GameDay live markets on
 * chain), with their details from ESPN. Cached briefly per server instance;
 * a finished match's details are kept, since they no longer change. */
import { Program, type Idl } from "@anchor-lang/core";
import { Connection, PublicKey } from "@solana/web3.js";
import outcomiaIdl from "../idl/outcomia.json";
import {
  MATCH_MARKETS,
  espnMatch,
  type EspnSummary,
  type Fixture,
} from "./gameday-fixtures";
import { serverConnectionConfig, serverRpcUrl } from "./rpc-config";

const ESPN = "https://site.api.espn.com/apis/site/v2/sports/soccer/all/summary";
const TTL_MS = 30_000;

interface LiveMarketRow {
  account: { fixtureId: { toNumber(): number } };
}
interface MarketRow {
  closeTs: { toNumber(): number };
}

/** Summaries of finished matches, by ESPN match id. */
const finished = new Map<number, EspnSummary>();

async function espn(id: number): Promise<EspnSummary | null> {
  const known = finished.get(id);
  if (known) return known;
  try {
    const r = await fetch(`${ESPN}?event=${id}`, {
      cache: "no-store",
      signal: AbortSignal.timeout(5_000),
    });
    if (!r.ok) return null;
    const summary = (await r.json()) as EspnSummary;
    if (summary.header?.competitions?.[0]?.status?.type?.state === "post")
      finished.set(id, summary);
    return summary;
  } catch {
    return null;
  }
}

async function load(): Promise<Fixture[]> {
  const program = new Program(outcomiaIdl as Idl, {
    connection: new Connection(serverRpcUrl(), serverConnectionConfig()),
  });
  const accounts = program.account as unknown as {
    liveMarket: { all(): Promise<LiveMarketRow[]> };
    predictionMarket: {
      fetchMultiple(keys: PublicKey[]): Promise<(MarketRow | null)[]>;
    };
  };
  const live = await accounts.liveMarket.all();
  const addresses = MATCH_MARKETS.flatMap((l) =>
    l.markets.map((m) => m.address),
  );
  const markets = await accounts.predictionMarket.fetchMultiple(
    addresses.map((a) => new PublicKey(a)),
  );
  const closeOf = new Map(
    addresses.map((a, i) => [a, markets[i]?.closeTs.toNumber() ?? null]),
  );

  // Every match with live markets, past ones too: the past matches list
  // shows them.
  const allLive = new Set(live.map((l) => l.account.fixtureId.toNumber()));
  const ids = new Set([...MATCH_MARKETS.map((l) => l.fixtureId), ...allLive]);

  const fixtures = await Promise.all(
    [...ids].map(async (id): Promise<Fixture | null> => {
      const summary = await espn(id);
      if (!summary) return null;
      const match = espnMatch(summary);
      const linked = MATCH_MARKETS.find((l) => l.fixtureId === id);
      const closes = (linked?.markets ?? [])
        .map((m) => closeOf.get(m.address))
        .filter((c): c is number => typeof c === "number");
      return {
        ...match,
        close: closes.length ? Math.min(...closes) : match.kickoff,
        live: allLive.has(id),
        markets: linked?.markets ?? [],
      };
    }),
  );
  return fixtures
    .filter((f): f is Fixture => f !== null)
    .sort((a, b) => a.kickoff - b.kickoff);
}

let cached: { at: number; value: Fixture[] } | null = null;
let pending: Promise<Fixture[]> | null = null;

/** GameDay's matches, at most TTL_MS old. Throws when the chain read fails
 * and nothing is cached. */
export async function gamedayFixtures(): Promise<Fixture[]> {
  if (cached && Date.now() - cached.at < TTL_MS) return cached.value;
  pending ??= load()
    .then((value) => {
      cached = { at: Date.now(), value };
      return value;
    })
    .finally(() => {
      pending = null;
    });
  try {
    return await pending;
  } catch (error) {
    if (cached) return cached.value;
    throw error;
  }
}
