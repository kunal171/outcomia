"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { AppHeader } from "../app-header";
import { useNetworkWallet } from "../network-wallet-provider";
import { NetworkHeader } from "../network-workspace";
import { useI18n } from "../preferences-provider";
import {
  GUIDE,
  guideNeighbours,
  inline,
  searchGuide,
  type GuideBlock,
  type GuidePage,
} from "../../lib/guide";

function Inline({ text }: { text: string }) {
  return (
    <>
      {inline(text).map((part, i) =>
        part.bold ? <strong key={i}>{part.text}</strong> : part.text,
      )}
    </>
  );
}

function Block({ block }: { block: GuideBlock }) {
  const { t } = useI18n();
  switch (block.kind) {
    case "p":
      return (
        <p>
          <Inline text={block.text} />
        </p>
      );
    case "steps":
      return (
        <ol className="hg-steps">
          {block.items.map((item, i) => (
            <li key={i}>
              <Inline text={item} />
            </li>
          ))}
        </ol>
      );
    case "list":
      return (
        <ul className="hg-list">
          {block.items.map((item, i) => (
            <li key={i}>
              <Inline text={item} />
            </li>
          ))}
        </ul>
      );
    case "image":
      return (
        <figure className="hg-figure">
          {/* Screenshots are fixed-size webp files; next/image adds nothing. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={block.src} alt={block.alt} loading="lazy" />
          {block.caption && <figcaption>{block.caption}</figcaption>}
        </figure>
      );
    case "tip":
    case "note":
    case "warning":
      return (
        <aside className={`hg-callout hg-callout-${block.kind}`}>
          <strong>
            {block.kind === "tip"
              ? t("Tip")
              : block.kind === "note"
                ? t("Note")
                : t("Careful")}
          </strong>
          <p>
            <Inline text={block.text} />
          </p>
        </aside>
      );
    case "terms":
      return (
        <dl className="hg-terms">
          {block.items.map(([term, text]) => (
            <div key={term}>
              <dt>{term}</dt>
              <dd>
                <Inline text={text} />
              </dd>
            </div>
          ))}
        </dl>
      );
    case "link":
      return (
        <p>
          <Link className="ui-btn ui-btn-primary" href={block.href}>
            {block.label} →
          </Link>
        </p>
      );
  }
}

/** Highlights the section being read in the "On this page" list. */
function useActiveSection(ids: string[]) {
  const [active, setActive] = useState(ids[0] ?? null);
  const key = ids.join("|");
  useEffect(() => {
    const nodes = key
      .split("|")
      .map((id) => document.getElementById(id))
      .filter((n): n is HTMLElement => !!n);
    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((e) => e.isIntersecting)
          .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
        if (visible[0]) setActive(visible[0].target.id);
      },
      { rootMargin: "-80px 0px -60% 0px" },
    );
    nodes.forEach((n) => observer.observe(n));
    return () => observer.disconnect();
  }, [key]);
  return active;
}

function Contents({ current }: { current: string }) {
  const { t } = useI18n();
  const [query, setQuery] = useState("");
  const pages = searchGuide(query);
  const groups = [...new Set(GUIDE.map((p) => p.group))];
  return (
    <nav className="hg-toc" aria-label={t("Guide pages")}>
      <label className="hg-search">
        <span className="sr-only">{t("Search the guide")}</span>
        <input
          type="search"
          value={query}
          placeholder={t("Search the guide")}
          onChange={(e) => setQuery(e.target.value)}
        />
      </label>
      {groups.map((group) => {
        const inGroup = pages.filter((p) => p.group === group);
        if (!inGroup.length) return null;
        return (
          <div key={group} className="hg-toc-group">
            <p>{group}</p>
            <ul>
              {inGroup.map((p) => (
                <li key={p.slug}>
                  <Link
                    href={`/guide/${p.slug}`}
                    aria-current={p.slug === current ? "page" : undefined}
                  >
                    {p.title}
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        );
      })}
      {!pages.length && <p className="hg-none">{t("No pages match.")}</p>}
    </nav>
  );
}

function Article({ page }: { page: GuidePage }) {
  const { t } = useI18n();
  const ids = page.sections.map((s) => s.id);
  const active = useActiveSection(ids);
  const { previous, next } = guideNeighbours(page.slug);
  return (
    <>
      <article className="hg-article" key={page.slug}>
        <p className="hg-crumb">
          {t("How to use")} · {page.group}
        </p>
        <h1>{page.title}</h1>
        <p className="hg-summary">{page.summary}</p>
        {page.sections.map((section) => (
          <section key={section.id} id={section.id} className="hg-section">
            <h2>
              <a href={`#${section.id}`} className="hg-anchor">
                {section.title}
              </a>
            </h2>
            {section.blocks.map((block, i) => (
              <Block key={i} block={block} />
            ))}
          </section>
        ))}
        <nav className="hg-pager" aria-label={t("Previous and next page")}>
          {previous ? (
            <Link href={`/guide/${previous.slug}`} className="hg-pager-prev">
              <small>{t("Previous")}</small>
              <span>← {previous.title}</span>
            </Link>
          ) : (
            <span />
          )}
          {next && (
            <Link href={`/guide/${next.slug}`} className="hg-pager-next">
              <small>{t("Next")}</small>
              <span>{next.title} →</span>
            </Link>
          )}
        </nav>
      </article>
      <nav className="hg-onpage" aria-label={t("On this page")}>
        <p>{t("On this page")}</p>
        <ul>
          {page.sections.map((s) => (
            <li key={s.id}>
              <a
                href={`#${s.id}`}
                aria-current={active === s.id ? "location" : undefined}
              >
                {s.title}
              </a>
            </li>
          ))}
        </ul>
      </nav>
    </>
  );
}

function Content({ page }: { page: GuidePage }) {
  return (
    <div className="hg-layout">
      <Contents current={page.slug} />
      <Article page={page} />
    </div>
  );
}

/** "How to use Outcomia": readable with or without a wallet. */
export function GuidePageView({ page }: { page: GuidePage }) {
  const { chain } = useNetworkWallet();
  if (chain === "solana")
    return (
      <div className="app-shell">
        <AppHeader />
        <main className="route-shell guide-page">
          <Content page={page} />
        </main>
      </div>
    );
  return (
    <div className="ui-standalone gd-standalone">
      <div className="entry-shell">
        <NetworkHeader />
        <main className="guide-page">
          <Content page={page} />
        </main>
      </div>
    </div>
  );
}
