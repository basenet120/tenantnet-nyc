import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { MutualAidLinks, RESOURCES_PATH } from "@/components/mutual-aid-links";
import styles from "@/components/mutual-aid.module.css";
import { RemoveSkillListing } from "@/components/remove-skill-listing";
import { SkillListingForm } from "@/components/skill-listing-form";
import { getSession, sessionBuildingId, signedOutPath } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { getAppStrings } from "@/lib/get-app-strings";
import { currentSkillListings, mutualAidReader } from "@/lib/mutual-aid";
import { titled } from "@/lib/page-title";

export const generateMetadata = titled("skills_title", mutualAidReader);

/**
 * The skills directory of the viewer's building: the households that chose to say what
 * they can help their neighbours with, by unit. Who is shown it, and which entries exist
 * for anyone, is decided in src/lib/mutual-aid.ts; this page lists them, gives a unit the
 * form for its own entry, and gives the tenant side's admins a way to remove one.
 */
export default async function SkillsPage() {
  const session = await getSession();
  if (!session) redirect(await signedOutPath());

  // A management rep is not told the page exists.
  const reader = mutualAidReader(session);
  if (!reader) notFound();

  // A system admin who has entered no building: there is no directory of every building.
  const buildingId = sessionBuildingId(session);
  if (!buildingId) redirect("/admin/system");

  const { t, dir } = await getAppStrings();
  const [building, listings] = await Promise.all([
    prisma.building.findUnique({ where: { id: buildingId }, select: { name: true } }),
    currentSkillListings(buildingId),
  ]);
  const own = session.type === "unit" ? listings.find((listing) => listing.unitId === session.unitId) : undefined;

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
            <h1 className="font-display text-2xl uppercase tracking-tight text-offwhite">{t("skills_title")}</h1>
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
          <p className="text-sm text-offwhite">{t("skills_intro")}</p>
          <p className="mt-3 text-xs text-[var(--color-text-secondary)]">{t("skills_who_sees")}</p>
          {reader === "keeper" && <p className="mt-3 text-xs text-[var(--color-text-secondary)]">{t("skills_admin_note")}</p>}
        </div>

        {session.type === "unit" && (
          <section>
            <h2 className="section-label">{t("skills_own_heading")}</h2>
            <SkillListingForm own={own ? { skills: own.skills, note: own.note } : null} />
          </section>
        )}

        <section>
          <h2 className="section-label">{t("skills_list_heading")}</h2>
          {listings.length === 0 ? (
            <p className="text-sm text-[var(--color-text-secondary)] text-center py-12">{t("skills_empty")}</p>
          ) : (
            <ul className="space-y-3">
              {listings.map((listing) => (
                <li key={listing.id} className={`card-dark ${styles.entry}`}>
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <h3 className="font-display text-base uppercase tracking-tight text-offwhite">
                      {t("common_unit")} {listing.unitLabel}
                    </h3>
                    {reader === "keeper" && <RemoveSkillListing id={listing.id} unit={listing.unitLabel} />}
                  </div>
                  <ul className="mt-3 flex flex-wrap gap-2">
                    {listing.skills.map((skill) => (
                      <li key={skill} className="badge badge-sage">
                        {t(`skill_${skill}`)}
                      </li>
                    ))}
                  </ul>
                  {/* As the household typed it, shown as text. */}
                  {listing.note && <p className="mt-3 text-sm text-offwhite whitespace-pre-wrap break-words">{listing.note}</p>}
                </li>
              ))}
            </ul>
          )}
        </section>

        <MutualAidLinks
          label={t("mutual_aid_more_label")}
          ways={[{ href: RESOURCES_PATH, title: t("resources_title"), description: t("resources_link_desc") }]}
        />
      </div>
    </div>
  );
}
