"use client";

import { useMemo, useState } from "react";
import { BN } from "@anchor-lang/core";
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import {
  getOutcomiaAccounts,
  getOutcomiaReadProgram,
} from "../../lib/outcomia";
import { derivePredictionPositionPda } from "../../lib/prediction";
import { useI18n } from "../preferences-provider";
import {
  PredictionTradeTicket,
  type PredictionTradeTicketProps,
} from "./trade-ticket";
import { PredictionOrderBook } from "./order-book";

/** One snapshot feeds the ticket and ladder; presentation never performs an RPC read,
 * except "Sell all", which reads the contracts you hold so it never asks for more. */
export function PredictionTradeWorkspace(props: PredictionTradeTicketProps) {
  const { t } = useI18n();
  const { connection } = useConnection();
  const owner = useWallet().publicKey;
  const reader = useMemo(
    () => getOutcomiaReadProgram(connection),
    [connection],
  );
  const [preset, setPreset] = useState<PredictionTradeTicketProps["preset"]>();

  async function take(side: "bid" | "ask", price: string, quantity: string) {
    // On a phone the ticket sits above the book; bring it into view.
    document
      .querySelector(".prediction-ticket")
      ?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    let amount = quantity,
      note: string | undefined;
    const market = props.snapshot?.book.market;
    if (side === "ask" && owner && market) {
      // A sell locks contracts you hold; cap it there.
      const position = await getOutcomiaAccounts(reader)
        .predictionPosition.fetchNullable(
          derivePredictionPositionPda(market, owner),
        )
        .catch(() => null);
      const held: BN =
        (props.outcome === "yes" ? position?.yesFree : position?.noFree) ??
        new BN(0);
      const label = props.outcome.toUpperCase();
      if (held.isZero()) {
        amount = "";
        note = t(
          "You hold no {value0} contracts. To bet against {value0}, buy {value1}.",
          {
            value0: label,
            value1: props.outcome === "yes" ? "NO" : "YES",
          },
        );
      } else if (held.lt(new BN(quantity))) {
        amount = held.toString();
        note = t("Capped at the {value0} {value1} contracts you hold.", {
          value0: held.toString(),
          value1: label,
        });
      }
    }
    setPreset((p) => ({
      side,
      price,
      quantity: amount,
      note,
      nonce: (p?.nonce ?? 0) + 1,
    }));
  }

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
        onTake={(side, price, quantity) => void take(side, price, quantity)}
      />
      <PredictionTradeTicket {...props} preset={preset} />
    </div>
  );
}
