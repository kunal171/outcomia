import type { Metadata } from "next";
import { TeamPickPage } from "../../../components/gameday/team-pick";

export const metadata: Metadata = { title: "Team picks | GameDay | Outcomia" };

export default function GameDayTeam() {
  return <TeamPickPage />;
}
