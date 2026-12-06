import { TrendingViewBeacon } from "../../../../components/trending/view-beacon";
import { MultiOutcomeDetail } from "../../../../components/multi-outcome/detail";
export default async function Page({
  params,
}: {
  params: Promise<{ address: string }>;
}) {
  const { address } = await params;
  return (
    <>
      <TrendingViewBeacon market={address} />
      <MultiOutcomeDetail address={address} />
    </>
  );
}
