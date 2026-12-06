import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { LiveMatch } from "../../../../components/gameday/live-match";

export const metadata: Metadata = {
  title: "GameDay live | Outcomia",
  description: "Trade what happens next in a live match.",
};

export default async function GameDayMatch({
  params,
}: {
  params: Promise<{ fixture: string }>;
}) {
  const { fixture } = await params;
  const id = Number(fixture);
  if (!/^\d{1,12}$/.test(fixture) || !Number.isSafeInteger(id)) notFound();
  return <LiveMatch fixtureId={id} />;
}
