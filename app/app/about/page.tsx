import type { Metadata } from "next";
import { AboutPage } from "../../components/site/about-page";

export const metadata: Metadata = {
  title: "About us | Outcomia",
  description:
    "Learn why Outcomia is building prediction markets with clear rules and verifiable results.",
};

export default function About() {
  return <AboutPage />;
}
