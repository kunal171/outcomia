import { chunk, MAX_KEYS_PER_LOAD } from "../batched-accounts";
import { decodePriceUpdate, pythPriceAccount, PYTH_RECEIVER_ID } from "../pyth";
import { isFreshQuote, parseHermes, pythDecimal, type Price } from "./usd";

const HERMES = "https://hermes.pyth.network/v2/updates/price/latest";
const SOLANA_MAINNET = "https://api.mainnet-beta.solana.com";
const PRICE_UPDATE_V2 = "22f123639d7ef4cd";

async function hermes(
  feeds: string[],
  env: NodeJS.ProcessEnv,
  transport: typeof fetch,
  nowSeconds: number,
): Promise<Record<string, Price>> {
  const key = env.PYTH_API_KEY?.trim();
  if (!key || !feeds.length) return {};
  try {
    const url = new URL(env.PYTH_HERMES_URL?.trim() || HERMES);
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) return {};
    for (const id of feeds) url.searchParams.append("ids[]", id);
    url.searchParams.set("parsed", "true");
    url.searchParams.set("ignore_invalid_price_ids", "true");
    const response = await transport(url, {
      headers: { authorization: `Bearer ${key}` },
      redirect: "error",
      signal: AbortSignal.timeout(4000),
    });
    return response.ok ? parseHermes(await response.json(), nowSeconds) : {};
  } catch {
    return {};
  }
}

/** Read the same verified Pyth feed through its public mainnet account. */
async function pushBatch(
  feeds: string[],
  rpc: URL,
  transport: typeof fetch,
  nowSeconds: number,
): Promise<Record<string, Price>> {
  const addresses = feeds.map((feed) => pythPriceAccount(feed.slice(2)).toBase58());
  const response = await transport(rpc, {
    method: "POST",
    headers: { "content-type": "application/json" },
    redirect: "error",
    signal: AbortSignal.timeout(4000),
    body: JSON.stringify({
      jsonrpc: "2.0", id: 1, method: "getMultipleAccounts",
      params: [addresses, { encoding: "base64", commitment: "confirmed" }],
    }),
  });
  if (!response.ok) return {};
  const { result } = await response.json();
  if (!Array.isArray(result?.value) || result.value.length !== feeds.length) return {};
  const prices: Record<string, Price> = {};
  for (const [index, id] of feeds.entries()) {
    const account = result.value[index];
    if (account?.owner !== PYTH_RECEIVER_ID.toBase58() || !Array.isArray(account.data) ||
        typeof account.data[0] !== "string" || account.data[1] !== "base64") continue;
    const data = Buffer.from(account.data[0], "base64");
    if (data.length < 101 || data.subarray(0, 8).toString("hex") !== PRICE_UPDATE_V2) continue;
    // Byte 40 holds the verification level. Full updates fit in the first 101 bytes.
    if (data[40] !== 1) continue;
    const price = decodePriceUpdate(data);
    if (price.feedId !== id.slice(2) || price.price <= BigInt(0) ||
        Math.abs(price.exponent) > 32 || !isFreshQuote(price.publishTime, nowSeconds)) continue;
    prices[id] = {
      usd: pythDecimal(price.price.toString(), price.exponent),
      source: "pyth",
      publishTime: price.publishTime,
    };
  }
  return prices;
}

/** Use authenticated Hermes where available, and the public Pyth accounts for gaps. */
export async function pythPrices(
  feeds: string[],
  env: NodeJS.ProcessEnv,
  transport: typeof fetch,
  nowSeconds: number,
): Promise<Record<string, Price>> {
  const prices = await hermes(feeds, env, transport, nowSeconds);
  const missing = feeds.filter((feed) => !prices[feed]);
  if (!missing.length) return prices;
  let rpc: URL;
  try {
    rpc = new URL(env.PYTH_SOLANA_RPC_URL?.trim() || SOLANA_MAINNET);
  } catch {
    return prices;
  }
  if (rpc.protocol !== "https:") return prices;
  const results = await Promise.allSettled(
    chunk(missing, MAX_KEYS_PER_LOAD).map((batch) => pushBatch(batch, rpc, transport, nowSeconds)),
  );
  for (const result of results) {
    if (result.status === "fulfilled") Object.assign(prices, result.value);
  }
  return prices;
}
