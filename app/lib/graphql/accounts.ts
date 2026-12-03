import { graphql, dedupe } from "./client";

export type AccountRecord = {
  address: string;
  accountType: string;
  data: unknown;
};

export type AccountPage = {
  nodes: AccountRecord[];
  sync: { revision: string };
  hasNextPage: boolean;
  endCursor: string | null;
};

export type AccountFilter = { offset: number; bytes: string };

export function getAccount(address: string) {
  return dedupe(`account:${address}`, () =>
    graphql<{ account: AccountRecord | null }>(
      `
        query GetAccount($address: String!) {
          account(address: $address) {
            address
            accountType
            data
          }
        }
      `,
      { address },
    ).then((result) => result.account),
  );
}

export function getAccounts(
  accountType: string,
  filters?: AccountFilter[],
  after: string | null = null,
  revision: string | null = null,
) {
  return graphql<{ accounts: AccountPage }>(
    `
      query GetAccounts(
        $type: String!
        $filters: [Memcmp!]
        $after: String
        $revision: String
      ) {
        accounts(
          accountType: $type
          filters: $filters
          after: $after
          revision: $revision
          first: 500
        ) {
          nodes {
            address
            accountType
            data
          }
          sync {
            revision
          }
          hasNextPage
          endCursor
        }
      }
    `,
    { type: accountType, filters, after, revision },
  ).then((result) => result.accounts);
}

export type RawAccount = {
  rawBase64: string;
  owner: string;
  lamports: string;
};

export function getRawAccounts(keys: string[]) {
  return graphql<{ rawAccounts: (RawAccount | null)[] }>(
    `
      query GetRawAccounts($keys: [String!]!) {
        rawAccounts(addresses: $keys)
      }
    `,
    { keys },
  ).then((result) => result.rawAccounts);
}

export type SharedBookSnapshotRecord = {
  book: AccountRecord | null;
  orders: AccountRecord[];
  levels: AccountRecord[];
};

/** A shared book with all its orders and price levels in one indexed read
 * (one consistent snapshot). Rejects when the indexer lacks the query or the
 * book is over its row cap; callers fall back to their paginated reads. */
export function getSharedBookSnapshot(book: string) {
  return graphql<{ sharedBookSnapshot: SharedBookSnapshotRecord }>(
    `
      query GetSharedBookSnapshot($book: String!) {
        sharedBookSnapshot(book: $book) {
          book { address accountType data }
          orders { address accountType data }
          levels { address accountType data }
        }
      }
    `,
    { book },
  ).then((result) => result.sharedBookSnapshot);
}

export type MarketWithMetadataPage = {
  nodes: { market: AccountRecord; metadata: AccountRecord | null }[];
  sync: { revision: string };
  hasNextPage: boolean;
  endCursor: string | null;
};

/** One page of markets joined with their metadata in one indexed read. */
export function getMarketsWithMetadata(
  accountType: "PredictionMarket" | "MultiOutcomeMarket",
  after: string | null,
) {
  return graphql<{ marketsWithMetadata: MarketWithMetadataPage }>(
    `
      query GetMarketsWithMetadata($type: String!, $after: String) {
        marketsWithMetadata(accountType: $type, after: $after, first: 500) {
          nodes {
            market { address accountType data }
            metadata { address accountType data }
          }
          sync { revision }
          hasNextPage
          endCursor
        }
      }
    `,
    { type: accountType, after },
  ).then((result) => result.marketsWithMetadata);
}
