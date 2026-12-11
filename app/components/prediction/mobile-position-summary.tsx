"use client";

import { useEffect, useState } from "react";
import { PublicKey } from "@solana/web3.js";
import { useConnection } from "@solana/wallet-adapter-react";
import {
  getOutcomiaAccounts,
  getOutcomiaReadProgram,
} from "../../lib/outcomia";
import {
  derivePredictionPositionPda,
  type PredictionPositionAccount,
} from "../../lib/prediction";
import { useI18n } from "../preferences-provider";

export function MobilePositionSummary({
  market,
  authority,
  refresh,
}: {
  market: string;
  authority: string;
  refresh: number;
}) {
  const { t } = useI18n();
  const { connection } = useConnection();
  const [position, setPosition] = useState<
    PredictionPositionAccount | null | undefined
  >();
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const marketKey = new PublicKey(market);
    const owner = new PublicKey(authority);
    const pda = derivePredictionPositionPda(marketKey, owner);
    void getOutcomiaAccounts(getOutcomiaReadProgram(connection))
      .predictionPosition.fetchNullable(pda)
      .then((latest) => {
        if (
          latest &&
          (!latest.market.equals(marketKey) || !latest.owner.equals(owner))
        ) {
          throw new Error("Unexpected position account");
        }
        if (!cancelled) {
          setPosition(latest);
          setFailed(false);
        }
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [authority, connection, market, refresh]);

  return (
    <section className="access-card" aria-label={t("Mobile wallet contracts")}>
      <h2>{t("Mobile wallet contracts")}</h2>
      {failed ? (
        <p role="alert">{t("Couldn’t load your mobile position.")}</p>
      ) : position === undefined ? (
        <p role="status">{t("Loading position…")}</p>
      ) : (
        <dl className="prediction-order-estimate">
          <div>
            <dt>{t("YES available")}</dt>
            <dd>{position?.yesFree.toString() ?? "0"}</dd>
          </div>
          <div>
            <dt>{t("NO available")}</dt>
            <dd>{position?.noFree.toString() ?? "0"}</dd>
          </div>
        </dl>
      )}
    </section>
  );
}
