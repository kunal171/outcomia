import { readableAmount } from "../lib/market-display";
import { SelfTradeError } from "../lib/self-trade";
import { failEarly } from "../lib/transactions/status";
import type { useI18n } from "./preferences-provider";

type Translate = ReturnType<typeof useI18n>["t"];

/** Shows an order that would fill the trader's own order in the failure
 * panel, translated, with the price to stay under (or over). Returns the
 * error to throw; anything else passes through unchanged. */
export function explainSelfTrade(e: unknown, t: Translate, decimals: number) {
  if (!(e instanceof SelfTradeError)) return e;
  const price = readableAmount(e.price, decimals),
    buy = e.side === "bid";
  const message =
    e.own > 1
      ? buy
        ? t(
            "That price would fill your own buy orders on the other outcomes. Set a price below {price} or cancel those orders.",
            { price },
          )
        : t(
            "That price would fill your own sell orders on the other outcomes. Set a price above {price} or cancel those orders.",
            { price },
          )
      : e.own
        ? buy
          ? t(
              "That price would fill your own buy order on another outcome. Set a price below {price} or cancel that order.",
              { price },
            )
          : t(
              "That price would fill your own sell order on another outcome. Set a price above {price} or cancel that order.",
              { price },
            )
        : buy
          ? t(
              "That price would fill your own sell order at {price}. Set a price below {price} or cancel that order.",
              { price },
            )
          : t(
              "That price would fill your own buy order at {price}. Set a price above {price} or cancel that order.",
              { price },
            );
  return failEarly({ message, detail: e.message });
}
