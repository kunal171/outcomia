import type { Metadata } from "next";
import { Landing } from "../components/landing/landing";

const title = "Outcomia | Every Outcome Has a Market.";
const description =
  "Explore GameDay Live on Solana Devnet, preview esports and find public prediction markets and community clubs.";

export const metadata: Metadata = {
  title,
  description,
  alternates: { canonical: "https://outcomia.xyz/" },
  openGraph: {
    title,
    description,
    siteName: "Outcomia",
    type: "website",
    url: "https://outcomia.xyz/",
  },
};

export default function HomePage() {
  return <Landing />;
}
