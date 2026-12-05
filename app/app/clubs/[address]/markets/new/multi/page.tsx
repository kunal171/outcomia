import { CreateMultiOutcome } from "../../../../../../components/multi-outcome/create";

export default async function NewClubMultiMarketPage({
  params,
}: {
  params: Promise<{ address: string }>;
}) {
  const { address } = await params;
  return <CreateMultiOutcome club={address} />;
}
