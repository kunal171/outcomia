/** Server-side callout summary for link previews. Reads chain state directly
 * through the server's RPC; never exposes the endpoint or its key. */
import { BN, Program, type Idl } from "@anchor-lang/core";
import { Connection, PublicKey } from "@solana/web3.js";
import outcomiaIdl from "../idl/outcomia.json";
import { calloutState, calloutTerms, parseOrderId } from "./callouts";
import { challengePda, challengeTerms } from "./challenges";
import { displayMetadata } from "./collateral-display";
import { resolveHeliusDevnetUrl } from "./rpc-config";
import { sharedBookPda, sharedOrderPda } from "./shared";

function endpoint() {
  const helius = resolveHeliusDevnetUrl(
    process.env.HELIUS_RPC_URL,
    process.env.HELIUS_API_KEY,
  );
  const configured = process.env.NEXT_PUBLIC_SOLANA_RPC_URL?.trim();
  return (
    helius ??
    (configured?.startsWith("https://")
      ? configured
      : "https://api.devnet.solana.com")
  );
}

export interface CalloutSummary {
  question: string;
  caller: string;
  callerOutcome: "YES" | "NO";
  takerOutcome: "YES" | "NO";
  cents: string;
  takerCost: string;
  payout: string;
  symbol: string;
  state: ReturnType<typeof calloutState>;
}

const amount = (atoms: BN, decimals: number) => {
  const scale = new BN(10).pow(new BN(decimals));
  const whole = atoms.div(scale).toString();
  const fraction = atoms
    .mod(scale)
    .toString()
    .padStart(decimals, "0")
    .replace(/0+$/, "");
  return fraction ? `${whole}.${fraction.slice(0, 2)}` : whole;
};

/** Null when the link does not point at a callout; never throws. */
export async function calloutSummary(
  marketAddress: string,
  orderParam: string,
): Promise<CalloutSummary | null> {
  try {
    const id = parseOrderId(orderParam);
    if (!id) return null;
    const market = new PublicKey(marketAddress);
    const program = new Program(outcomiaIdl as Idl, {
      connection: new Connection(endpoint(), "confirmed"),
    });
    const coder = program.coder.accounts;
    const connection = program.provider.connection;
    const book = sharedBookPda(market);
    const [orderInfo, marketInfo, bookInfo] =
      await connection.getMultipleAccountsInfo([
        sharedOrderPda(book, id),
        market,
        book,
      ]);
    if (!orderInfo || !marketInfo || !bookInfo) return null;
    for (const info of [orderInfo, marketInfo, bookInfo])
      if (!info.owner.equals(program.programId)) return null;
    const order = coder.decode("sharedOrder", orderInfo.data);
    const m = coder.decode("predictionMarket", marketInfo.data);
    const b = coder.decode("sharedBook", bookInfo.data);
    if (
      !order.market.equals(market) ||
      !order.book.equals(book) ||
      !("bid" in order.side)
    )
      return null;
    const metaInfo = await connection.getAccountInfo(m.metadata);
    const meta =
      metaInfo && metaInfo.owner.equals(program.programId)
        ? displayMetadata(coder.decode("marketMetadata", metaInfo.data))
        : null;
    // Once taken, show what was at stake rather than the empty remainder.
    const shown = order.remainingQuantity.isZero()
      ? { ...order, remainingQuantity: order.quantity }
      : order;
    const terms = calloutTerms(shown, b, 0);
    const decimals = b.quoteDecimals as number;
    const caller = (order.owner as PublicKey).toBase58();
    return {
      question: meta?.displayName ?? "Prediction market",
      caller: `${caller.slice(0, 4)}…${caller.slice(-4)}`,
      callerOutcome: terms.callerOutcome === "yes" ? "YES" : "NO",
      takerOutcome: terms.takerOutcome === "yes" ? "YES" : "NO",
      cents: `${order.price.muln(100).div(b.payoutPerContract).toString()}¢`,
      takerCost: amount(terms.takerCost, decimals),
      payout: amount(terms.payout, decimals),
      symbol: meta?.quoteSymbol ?? "",
      state: calloutState(order, m, Math.floor(Date.now() / 1000)),
    };
  } catch {
    return null;
  }
}

export interface ChallengeSummary {
  question: string;
  creator: string;
  creatorOutcome: "YES" | "NO";
  acceptorOutcome: "YES" | "NO";
  cents: string;
  acceptorStake: string;
  payout: string;
  symbol: string;
  open: boolean;
}

/** Null when the challenge is closed or the link is wrong; never throws.
 * The link key never reaches the server, so this shows public terms only. */
export async function challengeSummary(
  marketAddress: string,
  creatorAddress: string,
  idParam: string,
): Promise<ChallengeSummary | null> {
  try {
    const id = parseOrderId(idParam);
    if (!id) return null;
    const market = new PublicKey(marketAddress);
    const creator = new PublicKey(creatorAddress);
    const program = new Program(outcomiaIdl as Idl, {
      connection: new Connection(endpoint(), "confirmed"),
    });
    const coder = program.coder.accounts;
    const connection = program.provider.connection;
    const [challengeInfo, marketInfo] =
      await connection.getMultipleAccountsInfo([
        challengePda(program.programId, market, creator, id),
        market,
      ]);
    if (!challengeInfo || !marketInfo) return null;
    for (const info of [challengeInfo, marketInfo])
      if (!info.owner.equals(program.programId)) return null;
    const c = coder.decode("challenge", challengeInfo.data);
    const m = coder.decode("predictionMarket", marketInfo.data);
    if (!c.market.equals(market)) return null;
    const metaInfo = await connection.getAccountInfo(m.metadata);
    const meta =
      metaInfo && metaInfo.owner.equals(program.programId)
        ? displayMetadata(coder.decode("marketMetadata", metaInfo.data))
        : null;
    const mintInfo = await connection.getParsedAccountInfo(m.collateralMint);
    const decimals =
      (mintInfo.value?.data as { parsed?: { info?: { decimals?: number } } })
        ?.parsed?.info?.decimals ?? 6;
    const terms = challengeTerms(c, m.payoutPerContract);
    const key = creator.toBase58();
    return {
      question: meta?.displayName ?? "Prediction market",
      creator: `${key.slice(0, 4)}…${key.slice(-4)}`,
      creatorOutcome: terms.creatorOutcome === "yes" ? "YES" : "NO",
      acceptorOutcome: terms.acceptorOutcome === "yes" ? "YES" : "NO",
      cents: `${c.price.muln(100).div(m.payoutPerContract).toString()}¢`,
      acceptorStake: amount(terms.acceptorStake, decimals),
      payout: amount(terms.payout, decimals),
      symbol: meta?.quoteSymbol ?? "",
      open:
        "open" in m.status &&
        m.closeTs.toNumber() > Math.floor(Date.now() / 1000),
    };
  } catch {
    return null;
  }
}
