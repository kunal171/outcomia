import type { Metadata } from "next";
import { StatsPage } from "../../components/stats/stats-page";

export const metadata: Metadata = { title: "Platform stats | Outcomia" };
export default function Stats() {
  return <StatsPage />;
}
