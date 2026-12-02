import type { Metadata } from "next";
import { EsportsPage } from "../../components/esports/esports-page";

export const metadata: Metadata = { title: "Esports | Outcomia" };

export default function Esports() {
  return <EsportsPage />;
}
