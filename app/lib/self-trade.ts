import type { BN } from "@anchor-lang/core";

/** An order would fill the trader's own resting order, which the program
 * refuses. `price` is where that starts: a buy below it, or a sell above it,
 * stays clear of it. `own` counts the trader's orders in the way when they
 * sit on other outcomes (reached through a full set); 0 means the trader's
 * order on the same outcome's other side. */
export class SelfTradeError extends Error {
  constructor(
    readonly side: "bid" | "ask",
    readonly price: BN,
    readonly own = 0,
  ) {
    const mine = own ? side : side === "bid" ? "ask" : "bid";
    const orders = `${mine === "bid" ? "buy" : "sell"} order${own > 1 ? "s" : ""}`;
    super(
      `That price would fill your own ${orders}${own > 1 ? " on the other outcomes" : own ? " on another outcome" : ""}. ${side === "bid" ? "Lower" : "Raise"} your price or cancel ${own > 1 ? "those orders" : "that order"}.`,
    );
    this.name = "SelfTradeError";
  }
}
