import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { LocalResources } from "@/components/local-resources";
import { MutualAidLinks, SKILLS_PATH } from "@/components/mutual-aid-links";
import styles from "@/components/mutual-aid.module.css";
import { getSession, sessionBuildingId, signedOutPath } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { getAppStrings } from "@/lib/get-app-strings";
import { mutualAidReader } from "@/lib/mutual-aid";
import { titled } from "@/lib/page-title";

export const generateMetadata = titled("resources_title", mutualAidReader);

/**
 * The list of local resources of the viewer's building: businesses and services nearby
 * that neighbours recommend to each other. The units read it; the tenant rep, and a system
 * admin who has entered the building, keep it. Who reads is mutualAidReader() in
 * src/lib/mutual-aid.ts.
 */
export default async function ResourcesPage() {
  const session = await getSession();
  if (!session) redirect(await signedOutPath());

  // A management rep is not told the page exists.
  const reader = mutualAidReader(session);
  if (!reader) notFound();

  // A system admin who has entered no building: there is no list of every building.
  const buildingId = sessionBuildingId(session);
  if (!buildingId) redirect("/admin/system");

  const { t, dir } = await getAppStrings();
  const [building, resources] = await Promise.all([
    prisma.building.findUnique({ where: { id: buildingId }, select: { name: true } }),
    prisma.localResource.findMany({
      where: { buildingId },
      orderBy: [{ name: "asc" }, { id: "asc" }],
      select: { id: true, name: true, description: true, phone: true, address: true, url: true },
    }),
  ]);

  return (
    <div className="min-h-dvh" dir={dir}>
      <header className="border-b-2 border-sage px-5 sm:px-6 py-5">
        <div className="container-narrow flex items-center gap-4">
          <Link
            href="/dashboard"
            className="text-[var(--color-text-secondary)] hover:text-offwhite transition-colors"
            aria-label={t("nav_back_dashboard")}
          >
            <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5 rtl:-scale-x-100" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
              <path
                fillRule="evenodd"
                d="M9.707 16.707a1 1 0 01-1.414 0l-6-6a1 1 0 010-1.414l6-6a1 1 0 011.414 1.414L5.414 9H17a1 1 0 110 2H5.414l4.293 4.293a1 1 0 010 1.414z"
                clipRule="evenodd"
              />
            </svg>
          </Link>
          <div className="flex-1 min-w-0">
            <h1 className="font-display text-2xl uppercase tracking-tight text-offwhite">{t("resources_title")}</h1>
            <p className="text-xs uppercase tracking-[0.15em] text-[var(--color-text-secondary)] mt-0.5"><bdi>{building?.name}</bdi></p>
          </div>
          {/* On a phone the title needs the width: the sage line under it says the same. The
              wrapper hides it, because a utility cannot undo the display of .badge. */}
          <span className="hidden sm:block shrink-0">
            <span className="badge badge-sage">{t("mutual_aid_badge")}</span>
          </span>
        </div>
      </header>

      <div className="container-narrow py-8 space-y-10">
        <div className={styles.band}>
          <p className="text-sm text-offwhite">{t("resources_intro")}</p>
          <p className="mt-3 text-xs text-[var(--color-text-secondary)]">{t("resources_who_sees")}</p>
        </div>

        <LocalResources resources={resources} manage={reader === "keeper"} />

        <MutualAidLinks
          label={t("mutual_aid_more_label")}
          ways={[{ href: SKILLS_PATH, title: t("skills_title"), description: t("skills_link_desc") }]}
        />
      </div>
    </div>
  );
}
