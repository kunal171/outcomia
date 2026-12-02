"use client";

import { useState } from "react";
import {
  PredictionTradeTicket,
  type PredictionTradeTicketProps,
} from "./trade-ticket";
import { PredictionOrderBook } from "./order-book";

/** One snapshot feeds the ticket and ladder; presentation never performs an RPC read. */
export function PredictionTradeWorkspace(props: PredictionTradeTicketProps) {
  const [preset, setPreset] = useState<PredictionTradeTicketProps["preset"]>();
  return (
    <div className="prediction-trading-layout">
      <PredictionOrderBook
        snapshot={props.snapshot}
        loaded={props.loaded}
        failed={props.failed}
        outcome={props.outcome}
        decimals={props.decimals}
        symbol={props.symbol}
        disabled={props.pending}
        onPrice={props.onPrice}
        onTake={(side, price, quantity) => {
          // On a phone the ticket sits above the book; bring it into view.
          document
            .querySelector(".prediction-ticket")
            ?.scrollIntoView({ behavior: "smooth", block: "nearest" });
          setPreset((p) => ({
            side,
            price,
            quantity,
            nonce: (p?.nonce ?? 0) + 1,
          }));
        }}
      />
      <PredictionTradeTicket {...props} preset={preset} />
    </div>
  );
}
