import { PublicKey } from "@solana/web3.js";

/** Pyth SOL/USD feed id (the same on devnet and mainnet). */
export const SOL_USD_FEED_ID =
  "ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d";
/** Program that owns verified Pyth price accounts. */
export const PYTH_RECEIVER_ID = new PublicKey(
  "rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ",
);
/** Program whose shard-0 accounts Pyth keeps updated for each feed. */
export const PYTH_PUSH_ORACLE_ID = new PublicKey(
  "pythWSnswVUd12oZpeFP8e9CVaEqJg25g1Vtc2biRsT",
);
/** A Pyth price: `price * 10^exponent` USD, published at `publishTime`. */
export interface PythPrice {
  feedId: string;
  fullyVerified: boolean;
  price: bigint;
  conf: bigint;
  exponent: number;
  publishTime: number;
}

/** Address of Pyth's shared price account for a feed. */
export function pythPriceAccount(feedIdHex: string = SOL_USD_FEED_ID, shard = 0) {
  const shardBytes = Buffer.alloc(2);
  shardBytes.writeUInt16LE(shard);
  return PublicKey.findProgramAddressSync(
    [shardBytes, Buffer.from(feedIdHex, "hex")],
    PYTH_PUSH_ORACLE_ID,
  )[0];
}

/** Decodes a Pyth `PriceUpdateV2` account (Anchor layout).
 * Reads with DataView: the browser's Buffer polyfill (Next.js) has no
 * readBigInt64LE, so Buffer's 64-bit reads would throw in the app. */
export function decodePriceUpdate(data: Uint8Array): PythPrice {
  const bytes = Uint8Array.from(data);
  const view = new DataView(bytes.buffer);
  let offset = 8 + 32; // discriminator, write authority
  const level = bytes[offset];
  if (level !== 0 && level !== 1) throw new Error("Unknown Pyth verification level");
  offset += level === 0 ? 2 : 1; // Partial { num_signatures } or Full
  const feedId = Array.from(bytes.subarray(offset, offset + 32), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
  offset += 32;
  const price = view.getBigInt64(offset, true);
  const conf = view.getBigUint64(offset + 8, true);
  const exponent = view.getInt32(offset + 16, true);
  const publishTime = Number(view.getBigInt64(offset + 20, true));
  return { feedId, fullyVerified: level === 1, price, conf, exponent, publishTime };
}
