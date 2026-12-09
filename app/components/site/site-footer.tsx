"use client";
/** Footer on every page: copyright and site links. */
import Link from "next/link";
import { useI18n } from "../preferences-provider";
import { BrandMark } from "../workspace-brand";

export const CONTACT_EMAIL = "outcomia@gmail.com";

export function SiteFooter() {
  const { t } = useI18n();
  const year = new Date().getFullYear();
  return (
    <footer className="site-footer">
      <div className="site-footer-brand">
        <span className="site-footer-name">
          <BrandMark />
          <span>Outcomia</span>
        </span>
        <small>
          {t("© {value0} Outcomia. All rights reserved.", { value0: year })}
        </small>
        <small>{t("Runs on Solana devnet. Test tokens have no value.")}</small>
      </div>
      <nav aria-label={t("Footer")}>
        <Link href="/about">{t("About us")}</Link>
        <Link href="/terms">{t("Terms and conditions")}</Link>
        <Link href="/contact">{t("Contact us")}</Link>
        <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>
        <a
          href="https://x.com/outcomia"
          target="_blank"
          rel="noopener noreferrer"
        >
          X ↗
        </a>
        <a
          href="https://github.com/kunal171/outcomia"
          target="_blank"
          rel="noopener noreferrer"
        >
          GitHub ↗
        </a>
      </nav>
    </footer>
  );
}
