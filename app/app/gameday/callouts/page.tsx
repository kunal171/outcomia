import type { Metadata } from "next";
import { CalloutsHub } from "../../../components/callouts/callouts-hub";

export const metadata: Metadata = {
  title: "Callouts | Outcomia",
  description: "Pick a market, take a side and challenge a friend.",
};

export default function Callouts() {
  return <CalloutsHub />;
}
