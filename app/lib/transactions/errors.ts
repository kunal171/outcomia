/** Turns wallet, RPC and program failures into one short sentence a trader
 * can act on. The raw text is kept as `detail` for support, never shown by
 * default. */
import outcomiaIdl from "../../idl/outcomia.json";

export interface ExplainedError {
  /** Short, translatable sentence. */
  message: string;
  /** Program error name, when the program rejected the transaction. */
  code?: string;
  /** The original text, for a collapsed "technical details" view. */
  detail: string;
}

const PROGRAM_ERRORS = new Map<number, { name: string; msg: string }>(
  (
    outcomiaIdl as { errors?: { code: number; name: string; msg: string }[] }
  ).errors?.map((e) => [e.code, { name: e.name, msg: e.msg }]) ?? [],
);

/** Plain wording for the errors traders actually meet. Others use the
 * program's own message. */
const BOOK_CHANGED =
  "The order book changed while you were signing. Refresh and try again.";
const NOT_ALLOWED = "This wallet isn't allowed to do that.";
const FRIENDLY: Record<string, string> = {
  InsufficientFreeBalance:
    "Not enough free balance for this order. Deposit more or lower the amount.",
  InsufficientCollateral:
    "Not enough balance for this order. Deposit more or lower the amount.",
  InsufficientDepositFunds:
    "Your wallet doesn't hold enough of this token for the deposit.",
  InsufficientPredictionPositions:
    "You don't hold enough contracts for this. Lower the amount.",
  MarketPaused: "This market is paused. Try again later.",
  InvalidMarketStatus: "This market is not open for this action right now.",
  PredictionOpeningClosed: "Trading on this market has closed.",
  ClubClosed: "This club is closed.",
  MakerNotFifoHead: BOOK_CHANGED,
  MakerNotAtBestPrice: BOOK_CHANGED,
  OrdersDoNotCross: BOOK_CHANGED,
  PredictionOrdersDoNotCross: BOOK_CHANGED,
  SelfTradeNotAllowed:
    "This order would trade against your own order. Change the price.",
  PredictionSelfTrade:
    "This order would trade against your own order. Change the price.",
  PredictionOrderWouldCross:
    "This price would trade right away. Use a price that rests on the book.",
  PriceNotOnTick: "Use a price on the market's price steps.",
  InvalidPredictionPriceTick: "Use a price on the market's price steps.",
  QuantityNotOnLot: "Use a quantity in the market's lot size.",
  ChallengeUnavailable: "This challenge is no longer open.",
  ChallengeInviteMismatch: "This challenge was sent to a different wallet.",
  ChallengeSelfAccept: "You can't accept your own challenge.",
  Unauthorized: NOT_ALLOWED,
  UnauthorizedAdmin: NOT_ALLOWED,
  UnauthorizedSuperAdmin: NOT_ALLOWED,
  UnauthorizedOrderOwner: NOT_ALLOWED,
  UnauthorizedSharedOrderOwner: NOT_ALLOWED,
  UnauthorizedClubAdmin: NOT_ALLOWED,
  UnauthorizedClubOwner: NOT_ALLOWED,
};

const PATTERNS: [RegExp, string][] = [
  [
    /user rejected|rejected the request|request rejected|denied|cancell?ed by user|WalletSignTransactionError/i,
    "You cancelled the request in your wallet.",
  ],
  [
    /attempt to debit an account but found no record of a prior credit|insufficient lamports|insufficient funds for (fee|rent)/i,
    "Not enough SOL to pay the network fee. Get devnet SOL from the faucet.",
  ],
  [
    /block ?height exceeded|blockhash not found|TransactionExpired/i,
    "The transaction expired before it confirmed. Please try again.",
  ],
  [
    /broadcast reply was unavailable/i,
    "We couldn't confirm the transaction was sent. Check your wallet activity before trying again.",
  ],
  [
    /transaction too large|exceeds the packet limit|encoding overruns/i,
    "This is too large for one transaction. Try a smaller amount.",
  ],
  [
    /already in use/i,
    "That account already exists. Refresh the page and try again.",
  ],
  [
    /failed to fetch|network ?error|fetch failed|ECONNRESET|429|too many requests/i,
    "Network problem. Check your connection and try again.",
  ],
  [/wallet not connected|connect a wallet/i, "Connect your wallet first."],
];

/** Any object with a message counts: wallets throw their own error types,
 * and errors may come from another realm. */
const messageOf = (error: unknown) =>
  typeof error === "object" &&
  error !== null &&
  typeof (error as { message?: unknown }).message === "string"
    ? (error as { message: string }).message
    : null;

const textOf = (error: unknown): string => {
  if (messageOf(error) !== null) {
    const logs = (error as { logs?: string[] }).logs;
    return [messageOf(error), ...(Array.isArray(logs) ? logs : [])].join("\n");
  }
  if (typeof error === "string") return error;
  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
};

/** The program's error number from logs, an Anchor error or a hex code. */
export function programErrorCode(text: string): number | null {
  const anchor = /Error Number: (\d+)/.exec(text);
  if (anchor) return Number(anchor[1]);
  const custom = /custom program error: (0x[0-9a-f]+)/i.exec(text);
  if (custom) return parseInt(custom[1], 16);
  const json = /"Custom":\s*(\d+)/.exec(text);
  if (json) return Number(json[1]);
  return null;
}

/** The program error name in a failure, if any. */
export function programErrorName(error: unknown): string | null {
  const code = programErrorCode(textOf(error));
  return code === null ? null : (PROGRAM_ERRORS.get(code)?.name ?? null);
}

export function explainError(error: unknown): ExplainedError {
  if (error instanceof FriendlyError) return error.explained;
  const detail = textOf(error);
  // A wallet rejection can carry program logs from its own simulation, so
  // check the user's choice first.
  if (PATTERNS[0][0].test(detail)) return { message: PATTERNS[0][1], detail };
  const code = programErrorCode(detail);
  if (code !== null) {
    const known = PROGRAM_ERRORS.get(code);
    if (known)
      return {
        message: FRIENDLY[known.name] ?? `${known.msg}.`,
        code: known.name,
        detail,
      };
  }
  for (const [pattern, message] of PATTERNS.slice(1))
    if (pattern.test(detail)) return { message, detail };
  // Short messages written by the app itself are already readable.
  const own = messageOf(error);
  if (
    own !== null &&
    own.length <= 160 &&
    !/simulation|program|0x[0-9a-f]+|instruction \d/i.test(own)
  )
    return { message: own, detail };
  return {
    message: "The transaction failed. Nothing was changed. Please try again.",
    detail,
  };
}

/** An error whose message is already the plain sentence; the original stays
 * in `cause`. */
export class FriendlyError extends Error {
  constructor(
    readonly explained: ExplainedError,
    options?: { cause?: unknown },
  ) {
    super(explained.message, options);
    this.name = "FriendlyError";
  }
}
