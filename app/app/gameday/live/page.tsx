import type { Metadata } from "next";
import { GameDayPage } from "../../../components/gameday/gameday-page";

export const metadata: Metadata = { title: "GameDay | Outcomia" };

export default function GameDayLive() {
  return <GameDayPage />;
}
