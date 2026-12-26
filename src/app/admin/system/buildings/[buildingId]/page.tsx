import { redirect, notFound } from "next/navigation";
import { getSession } from "@/lib/auth";
import { prisma } from "@/lib/db";
import SystemAdminNav from "@/components/system-admin-nav";
import { BuildingRecordsBrowser } from "@/components/building-records-browser";
import { EnterBuildingButton } from "@/components/enter-building-button";
import { GovernanceModeForm } from "@/components/governance-mode-form";
import Link from "next/link";
import { getAdminStrings } from "@/lib/get-admin-strings";
import { getAppStrings } from "@/lib/get-app-strings";
import { accessOf, can, roleStamp, viewerFor } from "@/lib/permissions";
import { postVisibilityWhere } from "@/lib/post-filters";
import { membersOf } from "@/lib/roles";
import { newYorkDay } from "@/lib/new-york-time";
import { adminTitled } from "@/lib/page-title";
import { roleText } from "@/lib/role-wording";

export const generateMetadata = adminTitled(
  "building_info",
  (session, { buildingId }) => can(session, "manage_buildings") && prisma.building.count({ where: { id: buildingId } }),
);

export default async function BuildingDetailPage({
  params,
}: {
  params: Promise<{ buildingId: string }>;
}) {
  const session = await getSession();
  if (!session || session.type !== "admin" || !can(session, "manage_buildings")) {
    redirect("/admin/login");
  }

  const { buildingId } = await params;

  // The system admin's view of this building, whichever building the session has entered.
  // The count of posts goes through it like the list: both leave out what no admin opens.
  const visiblePosts = postVisibilityWhere(viewerFor(session, buildingId));

  const building = await prisma.building.findUnique({
    where: { id: buildingId },
    include: {
      _count: { select: { units: true, posts: { where: visiblePosts }, memberships: true, sections: true } },
      records: { orderBy: { createdAt: "asc" } },
    },
  });

  if (!building) notFound();

  // The building's admins: every account that has a role in it, the longest first.
  const admins = await membersOf(buildingId);

  // The posts themselves are for a session that has entered this building, which the
  // building's admin log records. From outside it, or from another building, none is read.
  const entered = session.buildingId === buildingId;

  const [recentPosts, pendingSignups, governance] = await Promise.all([
    entered
      ? prisma.post.findMany({
          where: visiblePosts,
          take: 10,
          orderBy: { createdAt: "desc" },
          include: { section: true, unit: { select: { label: true } }, admin: { select: { email: true, name: true } } },
        })
      : [],
    prisma.buildingSignup.count({ where: { status: "pending" } }),
    prisma.buildingGovernance.findUnique({ where: { buildingId }, select: { mode: true } }),
  ]);

  const [{ t, lang }, app] = await Promise.all([getAdminStrings(), getAppStrings()]);

  return (
    <div className="container-wide py-8">
      <div className="mb-6">
        <p className="section-label border-b-0 mb-1">{t("system_title")}</p>
        <h1 className="text-3xl tracking-tight"><bdi>{building.name}</bdi></h1>
      </div>

      <SystemAdminNav current="/admin/system/buildings" pendingSignups={pendingSignups} access={accessOf(session)} />

      {/* Quick Actions */}
      <div className="mt-6 flex flex-wrap gap-3">
        <EnterBuildingButton buildingId={building.id} target="admin" />
        <EnterBuildingButton buildingId={building.id} target="forum" />
      </div>

      {/* Building Info */}
      <div className="mt-8 grid grid-cols-1 sm:grid-cols-2 gap-6">
        <div className="card-dark">
          <h2 style={{ fontSize: "0.875rem" }} className="font-display text-sm uppercase tracking-widest text-terracotta mb-4">{t("building_info")}</h2>
          <dl className="space-y-2 text-sm">
            <div className="flex justify-between">
              <dt className="text-[var(--color-text-secondary)]">{t("building_address")}</dt>
              <dd className="text-offwhite"><bdi>{building.address}</bdi></dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-[var(--color-text-secondary)]">{t("building_borough")}</dt>
              <dd className="text-offwhite capitalize">{building.borough.replace("_", " ")}</dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-[var(--color-text-secondary)]">{t("building_zip")}</dt>
              <dd className="text-offwhite">{building.zip}</dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-[var(--color-text-secondary)]">{t("building_floors_units")}</dt>
              <dd className="text-offwhite">{building.floors} / {building.totalUnits}</dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-[var(--color-text-secondary)]">{t("building_type")}</dt>
              <dd className="text-offwhite capitalize">{building.buildingType.replace("_", " ")}</dd>
            </div>
            {building.block && (
              <div className="flex justify-between">
                <dt className="text-[var(--color-text-secondary)]">{t("building_ids")}</dt>
                <dd className="text-offwhite">{building.block} / {building.lot} / {building.bin}</dd>
              </div>
            )}
          </dl>
        </div>

        <div className="card-dark">
          <h2 style={{ fontSize: "0.875rem" }} className="font-display text-sm uppercase tracking-widest text-terracotta mb-4">{t("building_stats")}</h2>
          <div className="grid grid-cols-2 gap-4">
            <div>
              <p className="text-2xl font-display text-offwhite">{building._count.units}</p>
              <p className="text-xs text-[var(--color-text-secondary)] uppercase">{t("building_units")}</p>
            </div>
            <div>
              <p className="text-2xl font-display text-offwhite">{building._count.posts}</p>
              <p className="text-xs text-[var(--color-text-secondary)] uppercase">{t("admin_posts")}</p>
            </div>
            <div>
              <p className="text-2xl font-display text-offwhite">{building._count.memberships}</p>
              <p className="text-xs text-[var(--color-text-secondary)] uppercase">{t("building_admins")}</p>
            </div>
            <div>
              <p className="text-2xl font-display text-offwhite">{building._count.sections}</p>
              <p className="text-xs text-[var(--color-text-secondary)] uppercase">{t("building_sections")}</p>
            </div>
          </div>
        </div>
      </div>

      {/* How the building governs itself */}
      <div className="mt-8">
        <h2 className="section-label">{t("gov_mode_heading")}</h2>
        <GovernanceModeForm buildingId={building.id} mode={governance?.mode ?? "none"} />
      </div>

      {/* Admins */}
      <div className="mt-8">
        <h2 className="section-label">{t("building_admins")}</h2>
        <ul className="divide-y divide-[var(--color-border)]">
          {admins.map((admin) => (
            <li key={admin.id} className="flex items-baseline justify-between py-3">
              <div>
                <p className="text-sm font-semibold text-offwhite">
                  {admin.name || admin.email}
                </p>
                <p className="text-xs text-[var(--color-text-secondary)]">
                  {admin.email} &middot; <span className="text-terracotta-light">{roleText(roleStamp(admin.role), app.t, admin.role.side)}</span>
                </p>
              </div>
              <time className="text-xs text-[var(--color-text-secondary)]">
                {newYorkDay(admin.createdAt, lang)}
              </time>
            </li>
          ))}
        </ul>
      </div>

      {/* NYC Records */}
      {building.records.length > 0 && (
        <div className="mt-8">
          <h2 className="section-label">{t("building_records")}</h2>
          <BuildingRecordsBrowser records={building.records} buildingId={building.id} />
        </div>
      )}

      {/* Recent Posts */}
      <div className="mt-8">
        <h2 className="section-label">{t("building_recent_posts")}</h2>
        {!entered ? (
          <p className="text-sm text-[var(--color-text-secondary)]">{t("building_posts_after_entering")}</p>
        ) : recentPosts.length === 0 ? (
          <p className="text-sm text-[var(--color-text-secondary)]">{t("building_no_posts")}</p>
        ) : (
          <ul className="divide-y divide-[var(--color-border)]">
            {recentPosts.map((post) => (
              <li key={post.id}>
                <Link
                  href={`/post/${post.id}`}
                  className="flex items-baseline justify-between py-3 no-underline hover:bg-[var(--color-charcoal-light)] -mx-2 px-2 transition-colors"
                >
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-offwhite truncate" lang={post.language} dir="auto">
                      {post.title}
                    </p>
                    <p className="text-xs text-[var(--color-text-secondary)]">
                      {post.unit?.label ?? post.admin?.name ?? post.admin?.email ?? t("admin_unknown_author")} {t("mod_in")}{" "}
                      <span className="text-terracotta-light">{post.section.name}</span>
                    </p>
                  </div>
                  <time className="ms-4 shrink-0 text-xs text-[var(--color-text-secondary)]">
                    {newYorkDay(post.createdAt, lang)}
                  </time>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
