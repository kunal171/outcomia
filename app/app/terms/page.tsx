import type { Metadata } from "next";
import { TermsPage } from "../../components/site/terms-page";

export const metadata: Metadata = { title: "Terms and conditions | Outcomia" };

export default function Terms() {
  return <TermsPage />;
}
