import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { GuidePageView } from "../../../components/guide/guide-page";
import { GUIDE_SLUGS, guidePage } from "../../../lib/guide";

export const dynamicParams = false;

export function generateStaticParams() {
  return GUIDE_SLUGS.map((slug) => ({ slug }));
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const page = guidePage((await params).slug);
  return page
    ? {
        title: `${page.title} | How to use Outcomia`,
        description: page.summary,
      }
    : {};
}

export default async function GuideSlugPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const page = guidePage((await params).slug);
  if (!page) notFound();
  return <GuidePageView page={page} />;
}
