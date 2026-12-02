import type { Metadata } from "next";
import { ContactPage } from "../../components/site/contact-page";

export const metadata: Metadata = { title: "Contact | Outcomia" };

export default function Contact() {
  return <ContactPage />;
}
