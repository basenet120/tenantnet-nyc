import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import AdminNav from "@/components/admin-nav";
import { PublicBuilding } from "@/components/public-building";
import { PublicPageSwitch } from "@/components/public-page-switch";
import { getSession, sessionBuildingId } from "@/lib/auth";
import { getAdminStrings } from "@/lib/get-admin-strings";
import { getAppStrings } from "@/lib/get-app-strings";
import { accessOf, can } from "@/lib/permissions";
import { MIN_SHOWN, readPublicPageSettings } from "@/lib/public-page";
import { getSiteUrl } from "@/lib/site-url";
import { adminTitled } from "@/lib/page-title";

export const generateMetadata = adminTitled("public_page_title", (session) => can(session, "public_page"));

/**
 * Where the building's public page is opened and closed, with what will be public shown
 * first: for whoever holds "public_page" in the building. Anyone else is not told the page
 * exists. What is public is decided in src/lib/public-page.ts.
 */
export default async function PublicPageSettingsPage() {
  const session = await getSession();
  if (!session || session.type !== "admin") redirect("/admin/login");
  // A system admin opens a building's page after entering the building.
  if (!sessionBuildingId(session)) redirect("/admin/system");

  // Null for a role that does not hold the permission.
  const settings = await readPublicPageSettings(session);
  if (!settings) notFound();
  const { slug, tooSmall, managementCompany, page } = settings;

  const [{ t }, app] = await Promise.all([getAdminStrings(), getAppStrings()]);
  const open = slug !== null && !tooSmall;

  return (
    <div className="container-wide py-8">
      <div className="mb-6">
        <p className="section-label border-b-0 mb-1">{t("building_title")}</p>
        <h1 className="text-3xl tracking-tight">{t("public_page_title")}</h1>
      </div>

      <AdminNav current="/admin/public-page" access={accessOf(session)} buildingName={can(session, "manage_buildings") ? page.name : undefined} />

      <div className="mt-8 max-w-3xl space-y-8">
        <p className="text-sm text-[var(--color-text-secondary)]">{t("public_page_intro")}</p>

        {tooSmall ? (
          <p className="text-offwhite">{t("public_page_too_small").replace("{min}", String(MIN_SHOWN))}</p>
        ) : (
          <>
            {open ? (
              <div className="space-y-3">
                <p className="text-offwhite">{t("public_page_open")}</p>
                <p className="break-all">
                  <Link href={`/building/${slug}`} className="underline">
                    <bdi dir="ltr">{`${getSiteUrl()}/building/${slug}`}</bdi>
                  </Link>
                </p>
                <PublicPageSwitch open />
              </div>
            ) : (
              <p className="text-offwhite">{t("public_page_closed")}</p>
            )}

            <section>
              <h2 className="section-label">{t("public_page_know_heading")}</h2>
              <ul className="list-disc ps-5 space-y-2 text-sm text-[var(--color-text-secondary)]">
                <li>{t("public_page_know_never")}</li>
                <li>{t("public_page_know_tenants")}</li>
                <li>{t("public_page_know_copies")}</li>
                <li>
                  {managementCompany
                    ? t("public_page_know_company").replace("{company}", () => managementCompany)
                    : t("public_page_know_no_company")}
                </li>
              </ul>
            </section>

            <section>
              <h2 className="section-label">{t(open ? "public_page_preview_open" : "public_page_preview_closed")}</h2>
              <div className="border-2 border-dashed border-[var(--color-border-light)] p-5 sm:p-8">
                <PublicBuilding page={page} t={app.t} lang={app.lang} preview />
              </div>
            </section>

            {!open && <PublicPageSwitch open={false} />}
          </>
        )}
      </div>
    </div>
  );
}
