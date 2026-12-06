import type { Metadata } from "next";
import { TrendingPage } from "../../components/trending/trending-page";

export const metadata: Metadata = { title: "Trending | Outcomia" };
export default function Trending() {
  return <TrendingPage />;
}
