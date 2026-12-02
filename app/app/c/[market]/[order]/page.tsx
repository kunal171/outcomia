import type { Metadata } from "next";
import { CalloutView } from "../../../../components/callouts/callout-view";
import { calloutSummary } from "../../../../lib/callout-server";

/** The preview text messaging apps show next to the image. */
export async function generateMetadata({
  params,
}: {
  params: Promise<{ market: string; order: string }>;
}): Promise<Metadata> {
  const { market, order } = await params;
  const s = await calloutSummary(market, order);
  const title = s
    ? `${s.callerOutcome} at ${s.cents}: ${s.question}`
    : "Callout | Outcomia";
  const open = s?.state === "open" || s?.state === "partly";
  const description = !s
    ? "Someone made a call on Outcomia. Take the other side."
    : open
      ? `${s.caller} made a call. Take ${s.takerOutcome}: put in ${s.takerCost} to win ${s.payout} ${s.symbol}.`
      : `${s.caller} made a call. ${s.payout} ${s.symbol} goes to whoever is right.`;
  return {
    title,
    description,
    openGraph: { title, description },
    twitter: { card: "summary_large_image", title, description },
  };
}

export default async function CalloutPage({
  params,
}: {
  params: Promise<{ market: string; order: string }>;
}) {
  const { market, order } = await params;
  return <CalloutView market={market} order={order} />;
}
