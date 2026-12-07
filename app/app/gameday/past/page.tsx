import type { Metadata } from "next";
import { PastMatches } from "../../../components/gameday/past-matches";

export const metadata: Metadata = {
  title: "Past matches | Outcomia",
  description:
    "Finished GameDay matches, how their markets settled, and their GameDay live markets.",
};

export default function GameDayPast() {
  return <PastMatches />;
}
