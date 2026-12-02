"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useConnection } from "@solana/wallet-adapter-react";
import { PublicKey } from "@solana/web3.js";
import { unpackMint } from "@solana/spl-token";
import { clubMarketPda } from "../../lib/clubs";
import { displayMetadata } from "../../lib/collateral-display";
import {
  deriveProtocolConfigPda,
  getOutcomiaAccounts,
  getOutcomiaReadProgram,
  type MarketMetadataAccount,
} from "../../lib/outcomia";
import type { PredictionMarketAccount } from "../../lib/prediction";
import { useIndexerUpdates } from "../use-indexer-updates";

export interface CalloutMarket {
  key: PublicKey;
  market: PredictionMarketAccount;
  metadata: MarketMetadataAccount | null;
  decimals: number;
  feeBps: number;
}

/** A public binary market with everything a callout page shows. Club books
 * have their own membership rules, so their markets are refused. */
export function useCalloutMarket(address: string | null) {
  const { connection } = useConnection();
  const reader = useMemo(
    () => getOutcomiaReadProgram(connection),
    [connection],
  );
  const [data, setData] = useState<CalloutMarket | null>(null),
    [error, setError] = useState<string | null>(null),
    [revision, setRevision] = useState(0);
  const quiet = useRef(-1);
  useIndexerUpdates(
    () => setRevision((v) => (quiet.current = v + 1)),
    [address],
  );
  useEffect(() => {
    let dead = false;
    if (!address) return;
    if (revision !== quiet.current) setData(null);
    (async () => {
      let key: PublicKey;
      try {
        key = new PublicKey(address);
      } catch {
        throw new Error("This link has an invalid market address.");
      }
      const accounts = getOutcomiaAccounts(reader);
      const [market, club, config] = await Promise.all([
        accounts.predictionMarket.fetchNullable(key),
        connection.getAccountInfo(clubMarketPda(key), "confirmed"),
        accounts.protocolConfig.fetchNullable(deriveProtocolConfigPda()),
      ]);
      if (!market) throw new Error("Market not found on this network.");
      if (club) throw new Error("Callouts are for public markets only.");
      if (!config) throw new Error("Protocol configuration is unavailable.");
      const [metadata, mint] = await Promise.all([
        accounts.marketMetadata.fetchNullable(market.metadata),
        connection.getAccountInfo(market.collateralMint, "confirmed"),
      ]);
      if (metadata && !metadata.market.equals(key))
        throw new Error("Invalid market metadata.");
      if (!mint) throw new Error("Collateral token not found.");
      return {
        key,
        market: market as PredictionMarketAccount,
        metadata: metadata ? displayMetadata(metadata) : null,
        decimals: unpackMint(market.collateralMint, mint, mint.owner).decimals,
        feeBps: config.takerFeeBps,
      };
    })()
      .then((value) => {
        if (dead) return;
        setData(value);
        setError(null);
      })
      .catch((cause) => {
        if (!dead && revision !== quiet.current)
          setError(cause instanceof Error ? cause.message : String(cause));
      });
    return () => {
      dead = true;
    };
  }, [address, reader, connection, revision]);
  const refresh = useCallback(() => setRevision((v) => v + 1), []);
  return { data, error, refresh, reader };
}
