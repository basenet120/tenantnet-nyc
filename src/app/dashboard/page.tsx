import { redirect } from "next/navigation";
import Link from "next/link";
import { getSession, sessionBuildingId, signedOutPath } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { MutualAidLinks, RESOURCES_PATH, SKILLS_PATH } from "@/components/mutual-aid-links";
import { PostCard } from "@/components/post-card";
import { SectionNav } from "@/components/section-nav";
import { BuildingRecordsBrowser } from "@/components/building-records-browser";
import { RentStabilizedNotice } from "@/components/rent-stabilized-notice";
import { postVisibilityWhere, sectionVisibilityWhere } from "@/lib/post-filters";
import { getAppStrings, type AppStrings } from "@/lib/get-app-strings";

type PostWithRelations = {
  id: string;
  title: string;
  body: string;
  titleEn: string | null;
  bodyEn: string | null;
  isPinned: boolean;
  status: string | null;
  visibility: string;
  createdAt: Date;
  section: { name: string; tenantOnly: boolean; mutualAid: boolean };
  unit: { label: string } | null;
  admin: { email: string; role: string; name: string | null } | null;
  _count: { comments: number; images: number };
};

type Translate = (key: keyof AppStrings) => string;

function roleText(role: string, t: Translate) {
  if (role === "system_admin") return t("role_system_admin");
  if (role === "tenant_rep") return t("role_tenant_rep");
  if (role === "mgmt_rep") return t("role_mgmt_rep");
  return t("role_admin");
}

function authorLabel(post: { admin: { email: string; role: string; name: string | null } | null; unit: { label: string } | null }, t: Translate) {
  if (post.admin) {
    const role = roleText(post.admin.role, t);
    return post.admin.name ? `${post.admin.name} (${role})` : role;
  }
  if (post.unit) return `${t("common_unit")} ${post.unit.label}`;
  return t("post_unknown_author");
}

function roleBadgeLabel(session: NonNullable<Awaited<ReturnType<typeof getSession>>>, t: Translate) {
  if (session.type === "unit") return `${t("common_unit")} ${session.unitLabel}`;
  return roleText(session.role, t);
}

export default async function DashboardPage() {
  const session = await getSession();
  if (!session || (session.type !== "unit" && session.type !== "admin")) redirect(await signedOutPath());
  const isAdmin = session.type === "admin";

  const buildingId = sessionBuildingId(session);
  if (!buildingId) redirect("/admin/system");

  const { t, lang, dir } = await getAppStrings();

  const building = await prisma.building.findUnique({
    where: { id: buildingId },
    select: { name: true, address: true, buildingType: true },
  });

  const visiblePosts = postVisibilityWhere(session);

  const [myIssues, recentPosts, pinnedBulletins, sections, records] = await Promise.all([
    isAdmin
      ? (Promise.resolve([]) as Promise<PostWithRelations[]>)
      : (prisma.post.findMany({
          where: { AND: [visiblePosts, { unitId: session.unitId, status: { not: null } }] },
          include: { section: true, unit: { select: { label: true } }, admin: { select: { email: true, role: true, name: true } }, _count: { select: { comments: true, images: true } } },
          orderBy: { createdAt: "desc" },
          take: 5,
        }) as Promise<PostWithRelations[]>),
    prisma.post.findMany({
      where: visiblePosts,
      include: { section: true, unit: { select: { label: true } }, admin: { select: { email: true, role: true, name: true } }, _count: { select: { comments: true, images: true } } },
      orderBy: { createdAt: "desc" },
      take: 20,
    }) as Promise<PostWithRelations[]>,
    prisma.post.findMany({
      where: { AND: [visiblePosts, { isPinned: true }] },
      include: { section: true, unit: { select: { label: true } }, admin: { select: { email: true, role: true, name: true } }, _count: { select: { comments: true, images: true } } },
      orderBy: { createdAt: "desc" },
    }) as Promise<PostWithRelations[]>,
    // Through the rule for sections: a management rep is not shown a tenant-only one.
    prisma.section.findMany({ where: { AND: [{ buildingId }, sectionVisibilityWhere(session)] }, orderBy: { sortOrder: "asc" } }),
    prisma.buildingRecord.findMany({ where: { buildingId }, orderBy: { createdAt: "asc" } }),
  ]);

  const isMgmtRep = isAdmin && session.role === "mgmt_rep";

  return (
    <div className="min-h-dvh" dir={dir}>
      {/* Header */}
      <header className="border-b-2 border-[var(--color-border)] px-5 sm:px-6 py-5">
        <div className="container-narrow flex items-center justify-between">
          <div>
            <h1 className="font-display text-xl uppercase tracking-tight text-offwhite">
              {building?.name ?? "Building"}
            </h1>
            <p className="text-xs uppercase tracking-[0.15em] text-[var(--color-text-secondary)] mt-0.5">
              {t("dashboard_tenantnet")}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 sm:gap-3">
            {isAdmin ? (
              <>
                <Link
                  href="/admin"
                  className="btn btn-outline btn-sm no-underline"
                >
                  {t("dashboard_admin_panel")}
                </Link>
                <span className="badge badge-terracotta">{roleBadgeLabel(session, t)}</span>
              </>
            ) : (
              <span className="badge badge-terracotta">{t("common_unit")} {session.unitLabel}</span>
            )}
            {!isMgmtRep && (
              <Link href="/send-report" className="btn btn-outline btn-sm no-underline">
                {t("dashboard_send_report")}
              </Link>
            )}
            {/* The reports a unit sent, or the building's inbox. A management rep has neither, and is not told the page exists. */}
            {!isMgmtRep && (
              <Link href="/reports" className="btn btn-outline btn-sm no-underline">
                {t("dashboard_reports")}
              </Link>
            )}
            {/* One page for every role: a management rep reads there the documents shared with it. */}
            <Link href="/vault" className="btn btn-outline btn-sm no-underline">
              {t("dashboard_vault")}
            </Link>
            {!isMgmtRep && (
              <Link href="/new-post" className="btn btn-primary btn-sm no-underline">
                {t("dashboard_new_post")}
              </Link>
            )}
          </div>
        </div>
      </header>

      <main className="container-narrow py-8 space-y-10">
        {/* Pinned Bulletins */}
        {pinnedBulletins.length > 0 && (
          <section>
            <h2 className="section-label">{t("dashboard_pinned_bulletins")}</h2>
            <div className="space-y-3">
              {pinnedBulletins.map((post: PostWithRelations) => (
                <PostCard
                  key={post.id}
                  id={post.id}
                  title={post.title}
                  body={post.body}
                  titleEn={post.titleEn}
                  bodyEn={post.bodyEn}
                  authorLabel={authorLabel(post, t)}
                  sectionName={post.section.name}
                  status={post.status}
                  isPinned={post.isPinned}
                  visibility={post.visibility}
                  tenantOnly={post.section.tenantOnly}
                  mutualAid={post.section.mutualAid}
                  createdAt={post.createdAt}
                  commentCount={post._count.comments}
                  imageCount={post._count.images}
                  isAdmin={isAdmin}
                  lang={lang}
                />
              ))}
            </div>
          </section>
        )}

        {/* NYC Building Records */}
        {records.length > 0 && (
          <section>
            <h2 className="section-label">{t("dashboard_nyc_records")}</h2>
            <BuildingRecordsBrowser records={records} />
          </section>
        )}

        {/* Your Open Issues */}
        {myIssues.length > 0 && (
          <section>
            <h2 className="section-label">{t("dashboard_your_issues")}</h2>
            <div className="space-y-3">
              {myIssues.map((post: PostWithRelations) => (
                <PostCard
                  key={post.id}
                  id={post.id}
                  title={post.title}
                  body={post.body}
                  titleEn={post.titleEn}
                  bodyEn={post.bodyEn}
                  authorLabel={authorLabel(post, t)}
                  sectionName={post.section.name}
                  status={post.status}
                  isPinned={post.isPinned}
                  visibility={post.visibility}
                  tenantOnly={post.section.tenantOnly}
                  mutualAid={post.section.mutualAid}
                  createdAt={post.createdAt}
                  commentCount={post._count.comments}
                  imageCount={post._count.images}
                  isAdmin={isAdmin}
                  lang={lang}
                />
              ))}
            </div>
          </section>
        )}

        {/* Sections */}
        <section>
          <h2 className="section-label">{t("dashboard_sections")}</h2>
          <SectionNav sections={sections} tenantOnlyLabel={t("tenant_only_badge")} />
        </section>

        {/* The skills directory and the list of local resources: for the tenant side only.
            A management rep is not told that either exists. */}
        {!isMgmtRep && (
          <MutualAidLinks
            label={t("mutual_aid_more_label")}
            ways={[
              { href: SKILLS_PATH, title: t("skills_title"), description: t("skills_link_desc") },
              { href: RESOURCES_PATH, title: t("resources_title"), description: t("resources_link_desc") },
            ]}
          />
        )}

        {/* Recent Posts */}
        <section>
          <h2 className="section-label">{t("dashboard_recent_posts")}</h2>
          <div className="space-y-3">
            {recentPosts.map((post: PostWithRelations) => (
              <PostCard
                key={post.id}
                id={post.id}
                title={post.title}
                body={post.body}
                titleEn={post.titleEn}
                bodyEn={post.bodyEn}
                authorLabel={authorLabel(post, t)}
                sectionName={post.section.name}
                status={post.status}
                isPinned={post.isPinned}
                visibility={post.visibility}
                tenantOnly={post.section.tenantOnly}
                mutualAid={post.section.mutualAid}
                createdAt={post.createdAt}
                commentCount={post._count.comments}
                imageCount={post._count.images}
                isAdmin={isAdmin}
                lang={lang}
              />
            ))}
            {recentPosts.length === 0 && (
              <p className="text-sm text-[var(--color-text-secondary)] text-center py-12">
                {t("dashboard_no_posts")}
              </p>
            )}
          </div>
        </section>
      </main>

      {/* Rent stabilization notice for tenants */}
      {!isAdmin && building?.buildingType && (
        <RentStabilizedNotice buildingType={building.buildingType} />
      )}
    </div>
  );
}
