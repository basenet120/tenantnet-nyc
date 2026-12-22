import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth";
import { prisma } from "@/lib/db";
import SystemAdminNav from "@/components/system-admin-nav";
import Link from "next/link";
import { getAdminStrings } from "@/lib/get-admin-strings";
import { accessOf, can, viewerFor } from "@/lib/permissions";
import { postVisibilityWhere } from "@/lib/post-filters";
import { newYorkDay } from "@/lib/new-york-time";
import { adminTitled } from "@/lib/page-title";

export const generateMetadata = adminTitled("system_buildings");

export default async function BuildingsListPage() {
  const session = await getSession();
  if (!session || session.type !== "admin" || !can(session, "manage_buildings")) {
    redirect("/admin/login");
  }

  // Each building's posts are counted through the rule a list of them would go through.
  const visiblePosts = postVisibilityWhere(viewerFor(session, null));

  const [buildings, pendingSignups] = await Promise.all([
    prisma.building.findMany({
      orderBy: { createdAt: "desc" },
      include: {
        _count: { select: { units: true, posts: { where: visiblePosts }, memberships: true } },
      },
    }),
    prisma.buildingSignup.count({ where: { status: "pending" } }),
  ]);

  const { t, lang } = await getAdminStrings();

  return (
    <div className="container-wide py-8">
      <div className="mb-6">
        <p className="section-label border-b-0 mb-1">{t("system_title")}</p>
        <h1 className="text-3xl tracking-tight">{t("system_buildings")}</h1>
      </div>

      <SystemAdminNav current="/admin/system/buildings" pendingSignups={pendingSignups} access={accessOf(session)} />

      <div className="mt-8">
        {buildings.length === 0 ? (
          <div className="text-center py-16">
            <p className="text-[var(--color-text-secondary)] text-sm mb-4">{t("system_no_buildings")}</p>
            <Link href="/admin/onboard" className="btn btn-primary">{t("system_onboard")}</Link>
          </div>
        ) : (
          <div className="space-y-3">
            {buildings.map((b) => (
              <Link
                key={b.id}
                href={`/admin/system/buildings/${b.id}`}
                className="block card-dark no-underline hover:border-l-4 hover:border-l-terracotta transition-all"
              >
                <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-offwhite">{b.name}</p>
                    <p className="text-xs text-[var(--color-text-secondary)] mt-1">
                      {b.address} &middot; {b.borough.replace("_", " ")} &middot; {b.zip}
                    </p>
                  </div>
                  <div className="text-end">
                    <div className="flex flex-wrap justify-end gap-x-4 text-xs text-[var(--color-text-secondary)]">
                      <span>{t("admin_count_units").replace("{count}", String(b._count.units))}</span>
                      <span>{t("admin_count_posts").replace("{count}", String(b._count.posts))}</span>
                      <span>{t("admin_count_admins").replace("{count}", String(b._count.memberships))}</span>
                    </div>
                    <p className="text-xs text-[var(--color-text-secondary)] mt-1">
                      {newYorkDay(b.createdAt, lang)}
                    </p>
                  </div>
                </div>
              </Link>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
