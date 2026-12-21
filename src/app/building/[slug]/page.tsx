import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cache } from "react";
import { PublicBuilding } from "@/components/public-building";
import { getAppStrings } from "@/lib/get-app-strings";
import { readPublicPage } from "@/lib/public-page";

// The one page of a building that needs no session, and asks for none: whoever is signed in
// is shown what everyone is. What it holds, and whether there is one, is decided in
// src/lib/public-page.ts.

// Made for each request and stored nowhere, so that a page that was closed is gone.
export const dynamic = "force-dynamic";

type Props = { params: Promise<{ slug: string }> };

// Once a request, for the title and the page.
const readPage = cache(readPublicPage);

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const page = await readPage((await params).slug);
  const { t } = await getAppStrings();
  if (!page) return { title: t("not_found_title") };
  // The preview another site shows of a link (openGraph) stays the site's own: it is kept
  // there after the page is closed. For the same reason search engines are asked not to
  // list the page or keep a copy.
  return { title: page.name, description: t("public_description"), robots: { index: false, follow: false, noarchive: true } };
}

export default async function PublicBuildingPage({ params }: Props) {
  const page = await readPage((await params).slug);
  // Closed, never opened and never there are the same answer.
  if (!page) notFound();

  const { t, lang, dir } = await getAppStrings();
  return (
    <div className="container-narrow py-8" dir={dir}>
      <PublicBuilding page={page} t={t} lang={lang} />
    </div>
  );
}
