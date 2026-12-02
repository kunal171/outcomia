import type { Metadata } from "next";
import { CalloutCreate } from "../../../components/callouts/callout-create";

export const metadata: Metadata = { title: "New callout | Outcomia" };

export default async function NewCallout({
  searchParams,
}: {
  searchParams: Promise<{ market?: string }>;
}) {
  const { market } = await searchParams;
  return <CalloutCreate market={market ?? null} />;
}
