import Link from "next/link";
import { LeadsNowhere } from "@/components/breadcrumb";
import { getAppStrings } from "@/lib/get-app-strings";
import { titled } from "@/lib/page-title";

export const generateMetadata = titled("not_found_title");

/**
 * What nobody is shown: an address that leads nowhere, and what the visitor may not see. The
 * two read alike, so it says nothing about which one this is, and neither does the trail over it.
 */
export default async function NotFound() {
  const { t } = await getAppStrings();

  return (
    <div className="container-narrow py-24 text-center">
      <LeadsNowhere />
      <h1 className="font-display uppercase text-offwhite">{t("not_found_title")}</h1>
      <p className="mt-4 text-sm text-[var(--color-text-secondary)]">{t("not_found_text")}</p>
      <Link href="/" className="btn btn-outline mt-8 no-underline">
        {t("not_found_home")}
      </Link>
    </div>
  );
}
