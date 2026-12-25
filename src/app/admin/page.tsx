import { getSession, sessionBuildingId } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { redirect } from "next/navigation";
import Link from "next/link";
import AdminNav from "@/components/admin-nav";
import { InviteMgmtForm } from "@/components/invite-mgmt-form";
import { getAdminStrings } from "@/lib/get-admin-strings";
import { getAppStrings } from "@/lib/get-app-strings";
import { accessOf, can, type RoleSide } from "@/lib/permissions";
import { postVisibilityWhere } from "@/lib/post-filters";
import { newYorkDay } from "@/lib/new-york-time";
import { adminTitled } from "@/lib/page-title";
import { roleText } from "@/lib/role-wording";

export const generateMetadata = adminTitled("building_title");

type RecentPost = {
  id: string;
  title: string;
  language: string;
  createdAt: Date;
  section: { name: string };
  unit: { label: string } | null;
  admin: { name: string | null } | null;
  authorRole: string | null;
  authorSide: RoleSide | null;
};

export default async function AdminDashboardPage() {
  const session = await getSession();
  if (!session || session.type !== "admin") {
    redirect("/admin/login");
  }

  // System admin with no building context goes to system dashboard
  const buildingId = sessionBuildingId(session);
  if (!buildingId) redirect("/admin/system");

  const building = await prisma.building.findUnique({
    where: { id: buildingId },
    select: { name: true },
  });

  const todayStart = new Date();
  todayStart.setHours(0, 0, 0, 0);

  // The counts go through the same rule as the list: a number would tell a management rep
  // that private posts exist.
  const visiblePosts = postVisibilityWhere(session);

  const [openIssues, postsToday, totalPosts, recentPosts] = await Promise.all([
    prisma.post.count({
      where: { AND: [visiblePosts, { status: { in: ["reported", "acknowledged"] } }] },
    }),
    prisma.post.count({
      where: { AND: [visiblePosts, { createdAt: { gte: todayStart } }] },
    }),
    prisma.post.count({ where: visiblePosts }),
    prisma.post.findMany({
      where: visiblePosts,
      take: 10,
      orderBy: { createdAt: "desc" },
      include: { section: true, unit: { select: { label: true } }, admin: { select: { name: true } } },
    }) as Promise<RecentPost[]>,
  ]);

  const [{ t, lang }, app] = await Promise.all([getAdminStrings(), getAppStrings()]);
  // An admin who wrote a post, as every page names one: by the role the post was signed with, and
  // by name before it when the account has one. Never by email: a management rep reads this list.
  const signed = (post: RecentPost) => {
    const role = roleText(post.authorRole ?? "", app.t, post.authorSide ?? undefined);
    return post.admin?.name ? `${post.admin.name} (${role})` : role;
  };

  return (
    <div className="container-wide py-8">
      {/* Header */}
      <div className="mb-6">
        <p className="section-label border-b-0 mb-1">{t("building_title")}</p>
        <h1 className="text-3xl tracking-tight"><bdi>{building?.name ?? "TENANTNET.NYC"}</bdi></h1>
      </div>

      <AdminNav current="/admin" access={accessOf(session)} buildingName={can(session, "manage_buildings") ? building?.name ?? undefined : undefined} />

      {/* Stat Cards */}
      <div className="mt-8 grid grid-cols-1 gap-4 sm:grid-cols-3">
        <StatCard label={t("building_open_issues")} value={openIssues} accent="terracotta" />
        <StatCard label={t("building_posts_today")} value={postsToday} accent="amber" />
        <StatCard label={t("building_total_posts")} value={totalPosts} accent="sage" />
      </div>

      {/* Recent Activity */}
      <div className="mt-10">
        <h2 className="section-label">{t("building_recent_activity")}</h2>

        {recentPosts.length === 0 ? (
          <p className="text-sm text-[var(--color-text-secondary)]">{t("building_no_posts")}</p>
        ) : (
          <ul className="divide-y divide-[var(--color-border)]">
            {recentPosts.map((post: RecentPost) => (
              <li key={post.id}>
                <Link
                  href={`/post/${post.id}`}
                  className="flex items-baseline justify-between py-3 no-underline hover:bg-[var(--color-charcoal-light)] -mx-2 px-2 transition-colors"
                >
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold text-offwhite" lang={post.language} dir="auto">
                      {post.title}
                    </p>
                    <p className="text-xs text-[var(--color-text-secondary)]">
                      {post.unit?.label ?? (post.admin ? signed(post) : t("admin_unknown_author"))} {t("mod_in")}{" "}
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

      {/* For whoever gives roles in this building: a management rep is the one who gets invited. */}
      {can(session, "assign_roles") && <InviteMgmtForm />}
      {/* The page for every other role, and for changing one or taking it away. The row of
          links above holds it too, at its far end, where a narrow window has to scroll to it. */}
      {can(session, "assign_roles") && (
        <p className="mt-4">
          <Link href="/admin/admins" className="btn btn-outline btn-sm no-underline">
            {t("admins_title")}
          </Link>
        </p>
      )}
    </div>
  );
}

function StatCard({
  label,
  value,
  accent,
}: {
  label: string;
  value: number;
  accent: "terracotta" | "amber" | "sage";
}) {
  const borderColors = {
    terracotta: "border-l-terracotta",
    amber: "border-l-amber",
    sage: "border-l-sage",
  };

  return (
    <div
      className={`card-dark border-l-[3px] ${borderColors[accent]}`}
    >
      <p className="uppercase-label text-[var(--color-text-secondary)]">{label}</p>
      <p className="mt-1 font-display text-3xl text-offwhite">{value}</p>
    </div>
  );
}
