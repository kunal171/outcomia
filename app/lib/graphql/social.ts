/** Profiles, leaderboards and trader stats from the indexer. Amounts are raw
 * atoms of one mint, as strings; format them with that mint's decimals. */
import { graphql } from "./client";

export type Profile = {
  /** The owner's Solana wallet; null for a Canton-only profile. */
  wallet: string | null;
  /** Canton parties linked to this profile. */
  cantonParties: string[];
  username: string;
  displayName: string;
  bio: string;
  avatarHue: number;
  xHandle: string | null;
  showOnLeaderboards: boolean;
  createdAt: string;
  location: string | null;
  website: string | null;
  telegram: string | null;
  instagram: string | null;
  linkedin: string | null;
  discord: string | null;
  github: string | null;
  youtube: string | null;
};
const PROFILE_FIELDS =
  "wallet cantonParties username displayName bio avatarHue xHandle showOnLeaderboards createdAt location website telegram instagram linkedin discord github youtube";

export type ProfileInput = Omit<
  Profile,
  "wallet" | "cantonParties" | "createdAt"
>;
export type Period = "DAY" | "WEEK" | "MONTH" | "ALL";
export type TraderBoard =
  "VOLUME" | "ACTIVITY" | "MAKERS" | "PROFIT" | "ACCURACY";

export type MintRow = {
  mint: string;
  decimals: number | null;
  symbol: string | null;
  volume: string;
};
export type TraderRow = {
  rank: number;
  wallet: string;
  profile: Profile | null;
  volume: string | null;
  makerVolume: string | null;
  trades: number | null;
  markets: number | null;
  profit: string | null;
  invested: string | null;
  wins: number | null;
  losses: number | null;
};
export type MarketRow = {
  rank: number;
  market: string;
  kind: string;
  title: string | null;
  volume: string;
  trades: number;
  traders: number;
};
export type CallRow = {
  rank: number;
  wallet: string;
  profile: Profile | null;
  market: string;
  kind: string;
  title: string | null;
  outcome: string;
  outcomeLabel: string | null;
  price: string;
  payout: string;
  quantity: string;
  profit: string;
  multiple: string;
  signature: string;
  blockTime: string | null;
};
export type ClubRow = {
  rank: number;
  club: string;
  name: string;
  members: number;
  markets: number;
  volume: string;
  trades: number;
};
export type CreatorRow = {
  rank: number;
  wallet: string;
  profile: Profile | null;
  markets: number;
  volume: string;
  traders: number;
};
export type MintStats = {
  mint: string;
  decimals: number | null;
  volume: string;
  makerVolume: string;
  trades: number;
  markets: number;
  profit: string;
  wins: number;
  losses: number;
  unrealized: string;
  openMarkets: number;
  biggestWin: string | null;
  biggestLoss: string | null;
};
export type TraderStats = {
  wallet: string;
  profile: Profile | null;
  perMint: MintStats[];
  openPositions: {
    market: string;
    kind: string;
    title: string | null;
    mint: string | null;
    outcome: string;
    outcomeLabel: string | null;
    contracts: string;
  }[];
  settled: {
    market: string;
    kind: string;
    title: string | null;
    mint: string;
    profit: string;
  }[];
  recentTrades: {
    signature: string;
    blockTime: string | null;
    market: string;
    kind: string | null;
    title: string | null;
    mint: string | null;
    outcome: string;
    outcomeLabel: string | null;
    role: string;
    contracts: string;
    price: string;
  }[];
  clubs: { club: string; name: string | null; role: string }[];
};
export type MarketTraderRow = {
  rank: number;
  wallet: string;
  profile: Profile | null;
  volume: string;
  trades: number;
  holdings: { outcome: string; label: string | null; contracts: string }[];
  profit: string | null;
  /** Net cash from the market's trades, splits and merges, in atoms; null
   * from an indexer that predates the field. */
  netCash: string | null;
};

export type ProfileLookup = { wallet?: string; username?: string; party?: string };

export const PUBLIC_PROFILE_QUERY = `
  query Profile($wallet: String, $username: String, $party: String) {
    profile(wallet: $wallet, username: $username, party: $party) {
      ${PROFILE_FIELDS}
    }
  }
`;

const PER_MINT_FIELDS =
  "mint decimals volume makerVolume trades markets profit wins losses unrealized openMarkets biggestWin biggestLoss";

export const PUBLIC_TRADER_SUMMARY_QUERY = `
  query PublicTraderSummary($wallet: String!) {
    traderStats(wallet: $wallet) {
      wallet
      profile { ${PROFILE_FIELDS} }
      perMint { ${PER_MINT_FIELDS} }
    }
    leaderboardMints { mint symbol }
  }
`;

export async function getMyProfile(signal?: AbortSignal) {
  const data = await graphql<{ myProfile: Profile | null }>(
    `query MyProfile { myProfile { ${PROFILE_FIELDS} } }`,
    {},
    signal,
  );
  return data.myProfile;
}

export async function getProfile(by: ProfileLookup, signal?: AbortSignal) {
  const data = await graphql<{ profile: Profile | null }>(
    PUBLIC_PROFILE_QUERY,
    by,
    signal,
  );
  return data.profile;
}

/** Profiles with a Solana wallet matching a username prefix or display
 * name, best match first. */
export async function searchProfiles(query: string, first = 6) {
  const data = await graphql<{ searchProfiles: Profile[] }>(
    `query SearchProfiles($query: String!, $first: Int) { searchProfiles(query: $query, first: $first) { ${PROFILE_FIELDS} } }`,
    { query, first },
  );
  return data.searchProfiles;
}

export async function getProfiles(wallets: string[]) {
  if (wallets.length === 0) return [];
  const data = await graphql<{ profiles: Profile[] }>(
    `query Profiles($wallets: [String!]!) { profiles(wallets: $wallets) { ${PROFILE_FIELDS} } }`,
    { wallets: wallets.slice(0, 100) },
  );
  return data.profiles;
}

/** Profiles linked to up to 100 Canton parties; unlinked parties are left out. */
export async function getPartyProfiles(parties: string[]) {
  if (parties.length === 0) return [];
  const data = await graphql<{
    partyProfiles: { party: string; profile: Profile }[];
  }>(
    `query PartyProfiles($parties: [String!]!) { partyProfiles(parties: $parties) { party profile { ${PROFILE_FIELDS} } } }`,
    { parties: parties.slice(0, 100) },
  );
  return data.partyProfiles;
}

export async function updateProfile(input: ProfileInput) {
  const data = await graphql<{ updateProfile: Profile }>(
    `mutation UpdateProfile($input: ProfileInput!) {
      updateProfile(input: $input) { ${PROFILE_FIELDS} }
    }`,
    { input },
  );
  return data.updateProfile;
}

export async function getLeaderboardMints() {
  const data = await graphql<{
    leaderboardMints: MintRow[];
    leaderboardSlot: string | null;
  }>(`
    {
      leaderboardMints {
        mint
        decimals
        symbol
        volume
      }
      leaderboardSlot
    }
  `);
  return data;
}

export async function getTraderLeaderboard(
  board: TraderBoard,
  period: Period,
  mint: string,
  first = 25,
  offset = 0,
) {
  const data = await graphql<{ traderLeaderboard: TraderRow[] }>(
    `query Traders($board: TraderBoard!, $period: Period!, $mint: String!, $first: Int, $offset: Int) {
      traderLeaderboard(board: $board, period: $period, mint: $mint, first: $first, offset: $offset) {
        rank wallet profile { ${PROFILE_FIELDS} } volume makerVolume trades markets profit invested wins losses
      }
    }`,
    { board, period, mint, first, offset },
  );
  return data.traderLeaderboard;
}

export async function getMarketLeaderboard(
  period: Period,
  mint: string,
  first = 25,
) {
  const data = await graphql<{ marketLeaderboard: MarketRow[] }>(
    `
      query Markets($period: Period!, $mint: String!, $first: Int) {
        marketLeaderboard(period: $period, mint: $mint, first: $first) {
          rank
          market
          kind
          title
          volume
          trades
          traders
        }
      }
    `,
    { period, mint, first },
  );
  return data.marketLeaderboard;
}

export async function getBestCalls(mint: string, first = 25) {
  const data = await graphql<{ bestCalls: CallRow[] }>(
    `query Calls($mint: String!, $first: Int) {
      bestCalls(mint: $mint, first: $first) {
        rank wallet profile { ${PROFILE_FIELDS} } market kind title outcome outcomeLabel
        price payout quantity profit multiple signature blockTime
      }
    }`,
    { mint, first },
  );
  return data.bestCalls;
}

export async function getClubLeaderboard(
  period: Period,
  mint: string,
  first = 25,
) {
  const data = await graphql<{ clubLeaderboard: ClubRow[] }>(
    `
      query Clubs($period: Period!, $mint: String!, $first: Int) {
        clubLeaderboard(period: $period, mint: $mint, first: $first) {
          rank
          club
          name
          members
          markets
          volume
          trades
        }
      }
    `,
    { period, mint, first },
  );
  return data.clubLeaderboard;
}

export async function getCreatorLeaderboard(
  period: Period,
  mint: string,
  first = 25,
) {
  const data = await graphql<{ creatorLeaderboard: CreatorRow[] }>(
    `query Creators($period: Period!, $mint: String!, $first: Int) {
      creatorLeaderboard(period: $period, mint: $mint, first: $first) {
        rank wallet profile { ${PROFILE_FIELDS} } markets volume traders
      }
    }`,
    { period, mint, first },
  );
  return data.creatorLeaderboard;
}

export async function getTraderStats(wallet: string) {
  const data = await graphql<{ traderStats: TraderStats }>(
    `query Stats($wallet: String!) {
      traderStats(wallet: $wallet) {
        wallet profile { ${PROFILE_FIELDS} }
        perMint { ${PER_MINT_FIELDS} }
        openPositions { market kind title mint outcome outcomeLabel contracts }
        settled { market kind title mint profit }
        recentTrades { signature blockTime market kind title mint outcome outcomeLabel role contracts price }
        clubs { club name role }
      }
    }`,
    { wallet },
  );
  return data.traderStats;
}

export async function getMarketTraders(market: string, first = 25) {
  const query = (fields: string) =>
    graphql<{ marketTraders: MarketTraderRow[] }>(
      `query MarketTraders($market: String!, $first: Int) {
        marketTraders(market: $market, first: $first) {
          rank wallet profile { ${PROFILE_FIELDS} } volume trades holdings { outcome label contracts } profit ${fields}
        }
      }`,
      { market, first },
    );
  try {
    return (await query("netCash")).marketTraders;
  } catch {
    // An indexer from before `netCash`: everything but the net result.
    return (await query("")).marketTraders.map((r) => ({
      ...r,
      netCash: null,
    }));
  }
}
