"use client";
import { useI18n } from "./preferences-provider";

type Outcome = {
  yes?: object;
  no?: object;
  invalid?: object;
  winner?: ArrayLike<ArrayLike<number>>;
};

/** A card's result line: the final outcome, or the proposed one while it can
 * still be disputed. Renders nothing before a proposal. */
export function MarketResult({
  final,
  proposed,
  labels,
}: {
  final?: object | null;
  proposed?: object | null;
  labels?: string[];
}) {
  const { t } = useI18n();
  const outcome = (final ?? proposed) as Outcome | null | undefined;
  if (!outcome) return null;
  const name = outcome.winner
    ? (labels?.[Number(outcome.winner[0]?.[0])] ?? "")
    : outcome.yes
      ? t("YES")
      : outcome.no
        ? t("NO")
        : t("Invalid");
  return (
    <p className="market-card-result" data-final={!!final}>
      <span>{final ? t("Result") : t("Proposed result")}</span>
      <strong>{name}</strong>
    </p>
  );
}
