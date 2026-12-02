import type { Metadata } from "next";
import { ChallengeView } from "../../../../../components/callouts/challenge-view";
import { challengeSummary } from "../../../../../lib/callout-server";

type Params = Promise<{ market: string; creator: string; id: string }>;

/** Public terms only: the link key stays in the part after # in the browser. */
export async function generateMetadata({
  params,
}: {
  params: Params;
}): Promise<Metadata> {
  const { market, creator, id } = await params;
  const s = await challengeSummary(market, creator, id);
  const title = s
    ? `${s.creator} challenges you: ${s.creatorOutcome} at ${s.cents}`
    : "Challenge | Outcomia";
  const description = s
    ? `${s.question} Take ${s.acceptorOutcome}: put in ${s.acceptorStake} to win ${s.payout} ${s.symbol}.`
    : "A private challenge on Outcomia.";
  return {
    title,
    description,
    openGraph: { title, description },
    twitter: { card: "summary_large_image", title, description },
  };
}

export default async function ChallengePage({ params }: { params: Params }) {
  const { market, creator, id } = await params;
  return <ChallengeView market={market} creator={creator} id={id} />;
}
