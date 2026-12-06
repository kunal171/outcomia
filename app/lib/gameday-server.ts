/** Server side of GameDay's match list: which matches to show (pre-match
 * markets linked in MATCH_MARKETS, and matches with GameDay live markets on
 * chain), with their details from ESPN. Cached briefly per server instance. */
import { Program, type Idl } from "@anchor-lang/core";
import { Connection, PublicKey } from "@solana/web3.js";
import outcomiaIdl from "../idl/outcomia.json";
import {
  MATCH_MARKETS,
  SHOWN_AFTER_KICKOFF,
  espnMatch,
  type EspnSummary,
  type Fixture,
} from "./gameday-fixtures";
import { serverConnectionConfig, serverRpcUrl } from "./rpc-config";

const ESPN = "https://site.api.espn.com/apis/site/v2/sports/soccer/all/summary";
const TTL_MS = 30_000;
/** Live markets close 2h15m after kickoff; older ones are not looked up. */
const LIVE_LOOKBACK = SHOWN_AFTER_KICKOFF + 135 * 60;

interface LiveMarketRow {
  account: { market: PublicKey; fixtureId: { toNumber(): number } };
}
interface MarketRow {
  closeTs: { toNumber(): number };
}

async function espn(id: number): Promise<EspnSummary | null> {
  try {
    const r = await fetch(`${ESPN}?event=${id}`, {
      cache: "no-store",
      signal: AbortSignal.timeout(5_000),
    });
    return r.ok ? ((await r.json()) as EspnSummary) : null;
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
  const addresses = [
    ...MATCH_MARKETS.flatMap((l) => l.markets.map((m) => m.address)),
    ...live.map((l) => l.account.market.toBase58()),
  ];
  const markets = await accounts.predictionMarket.fetchMultiple(
    addresses.map((a) => new PublicKey(a)),
  );
  const closeOf = new Map(
    addresses.map((a, i) => [a, markets[i]?.closeTs.toNumber() ?? null]),
  );

  // Matches with live markets that close from LIVE_LOOKBACK ago on.
  const now = Date.now() / 1000;
  const liveMatches = new Set<number>();
  for (const l of live) {
    const close = closeOf.get(l.account.market.toBase58());
    if (close !== null && close !== undefined && close >= now - LIVE_LOOKBACK)
      liveMatches.add(l.account.fixtureId.toNumber());
  }
  const allLive = new Set(live.map((l) => l.account.fixtureId.toNumber()));
  const ids = new Set([
    ...MATCH_MARKETS.map((l) => l.fixtureId),
    ...liveMatches,
  ]);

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
