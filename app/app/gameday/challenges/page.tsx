import type { Metadata } from "next";
import { MyChallenges } from "../../../components/callouts/my-challenges";

export const metadata: Metadata = {
  title: "My challenges | Outcomia",
  description: "Challenges you sent and ones sent to your wallet.",
};

export default function Challenges() {
  return <MyChallenges />;
}
