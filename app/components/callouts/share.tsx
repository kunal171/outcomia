"use client";
import { useEffect, useState } from "react";
import { useI18n } from "../preferences-provider";

/** Copy, the phone's share sheet, and links for the apps people argue in. */
export function CalloutShare({ path, text }: { path: string; text: string }) {
  const { t } = useI18n();
  const [url, setUrl] = useState(path),
    [copied, setCopied] = useState(false),
    [native, setNative] = useState(false);
  useEffect(() => {
    setUrl(new URL(path, window.location.origin).toString());
    setNative(typeof navigator.share === "function");
  }, [path]);
  const message = `${text} ${url}`;
  const links = [
    ["WhatsApp", `https://wa.me/?text=${encodeURIComponent(message)}`],
    [
      "X",
      `https://twitter.com/intent/tweet?text=${encodeURIComponent(text)}&url=${encodeURIComponent(url)}`,
    ],
    [
      "Telegram",
      `https://t.me/share/url?url=${encodeURIComponent(url)}&text=${encodeURIComponent(text)}`,
    ],
  ] as const;
  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    } catch {
      setCopied(false);
    }
  }
  return (
    <div className="callout-share">
      <label className="callout-link">
        <span className="ui-eyebrow">{t("Your callout link")}</span>
        <input readOnly value={url} onFocus={(e) => e.currentTarget.select()} />
      </label>
      <div className="callout-share-actions">
        {native && (
          <button
            type="button"
            className="ui-btn ui-btn-primary"
            onClick={() =>
              void navigator.share({ text, url }).catch(() => undefined)
            }
          >
            {t("Share")}
          </button>
        )}
        <button
          type="button"
          className={native ? "ui-btn" : "ui-btn ui-btn-primary"}
          onClick={() => void copy()}
        >
          {copied ? t("Copied") : t("Copy link")}
        </button>
        {links.map(([label, href]) => (
          <a
            key={label}
            className="ui-btn"
            href={href}
            target="_blank"
            rel="noreferrer"
          >
            {label}
          </a>
        ))}
      </div>
    </div>
  );
}
