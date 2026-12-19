import { redirect, notFound } from "next/navigation";
import Link from "next/link";
import { getSession, sessionBuildingId, signedOutPath } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { PostCard } from "@/components/post-card";
import { PostStatus } from "@/generated/prisma/client";
import { postVisibilityWhere, sectionVisibilityWhere } from "@/lib/post-filters";
import { getAppStrings, type AppStrings } from "@/lib/get-app-strings";

const STATUS_OPTIONS = ["all", "reported", "acknowledged", "fixed", "unresolved"] as const;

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

export default async function SectionFeedPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ status?: string }>;
}) {
  const session = await getSession();
  if (!session || (session.type !== "unit" && session.type !== "admin")) {
    redirect(await signedOutPath());
  }
  const isAdmin = session.type === "admin";

  const buildingId = sessionBuildingId(session);
  if (!buildingId) redirect("/admin/system");

  const { t, lang } = await getAppStrings();
  const { slug } = await params;
  const { status } = await searchParams;

  // Through the rule for sections: a tenant-only section is not found by a management rep,
  // exactly as a section that does not exist.
  const section = await prisma.section.findFirst({
    where: { AND: [{ buildingId, slug }, sectionVisibilityWhere(session)] },
  });

  if (!section) {
    notFound();
  }

  const statusFilter =
    status && status !== "all" && Object.values(PostStatus).includes(status as PostStatus)
      ? (status as PostStatus)
      : undefined;

  const posts = await prisma.post.findMany({
    where: {
      AND: [
        postVisibilityWhere(session),
        { sectionId: section.id, ...(statusFilter ? { status: statusFilter } : {}) },
      ],
    },
    include: {
      section: true,
      unit: { select: { label: true } },
      admin: { select: { email: true, role: true, name: true } },
      _count: { select: { comments: true, images: true } },
    },
    orderBy: [{ isPinned: "desc" }, { createdAt: "desc" }],
  });

  return (
    <div className="min-h-dvh">
      {/* Header */}
      <header className="border-b-2 border-[var(--color-border)] px-5 sm:px-6 py-5">
        <div className="container-narrow flex items-center gap-4">
          <Link
            href="/dashboard"
            className="text-[var(--color-text-secondary)] hover:text-offwhite transition-colors"
            aria-label="Back to dashboard"
          >
            <svg
              xmlns="http://www.w3.org/2000/svg"
              className="h-5 w-5"
              viewBox="0 0 20 20"
              fill="currentColor"
            >
              <path
                fillRule="evenodd"
                d="M9.707 16.707a1 1 0 01-1.414 0l-6-6a1 1 0 010-1.414l6-6a1 1 0 011.414 1.414L5.414 9H17a1 1 0 110 2H5.414l4.293 4.293a1 1 0 010 1.414z"
                clipRule="evenodd"
              />
            </svg>
          </Link>
          <div className="flex-1">
            <h1 className="font-display text-2xl uppercase tracking-tight text-offwhite">
              {section.name}
            </h1>
            <p className="text-xs uppercase tracking-[0.15em] text-[var(--color-text-secondary)] mt-0.5">
              {roleBadgeLabel(session, t)}
            </p>
          </div>
        </div>
      </header>

      <main className="container-narrow py-8">
        {/* Who cannot read this section, and what that does not protect against. */}
        {section.tenantOnly && (
          <div className="mb-8 border-2 border-sage bg-[var(--color-charcoal-light)] p-4">
            <p className="text-sm text-offwhite">
              <span className="badge badge-sage me-2">{t("tenant_only_badge")}</span>
              {t("tenant_only_notice")}
            </p>
            <p className="mt-3 text-xs text-[var(--color-text-secondary)]">{t("tenant_only_discovery")}</p>
          </div>
        )}

        {/* Status filter pills */}
        {section.hasIssueTracking && (
          <div className="flex flex-wrap gap-2 pb-6">
            {STATUS_OPTIONS.map((option) => {
              const isActive =
                option === "all"
                  ? !status || status === "all"
                  : status === option;
              return (
                <Link
                  key={option}
                  href={
                    option === "all"
                      ? `/section/${slug}`
                      : `/section/${slug}?status=${option}`
                  }
                  className={`px-4 py-2 text-xs font-display uppercase tracking-[0.08em] border-2 whitespace-nowrap no-underline transition-colors ${
                    isActive
                      ? "bg-terracotta border-terracotta text-offwhite"
                      : "bg-transparent border-[var(--color-border)] text-[var(--color-text-secondary)] hover:border-[var(--color-border-light)]"
                  }`}
                >
                  {t(`section_${option}` as "section_all" | "section_reported" | "section_acknowledged" | "section_fixed" | "section_unresolved")}
                </Link>
              );
            })}
          </div>
        )}

        {/* New Post button (a management rep reads and comments; POST /api/posts refuses it) */}
        {!(isAdmin && session.role === "mgmt_rep") && (
          <Link
            href={`/new-post?section=${slug}`}
            className="btn btn-primary w-full mb-8 no-underline"
          >
            {t("section_new_post")}
          </Link>
        )}

        {/* Post list */}
        <div className="space-y-3">
          {posts.length === 0 ? (
            <div className="text-center py-16">
              <p className="text-[var(--color-text-secondary)] text-sm">
                {t("section_no_posts")}
              </p>
            </div>
          ) : (
            posts.map((post) => (
              <PostCard
                key={post.id}
                id={post.id}
                title={post.title}
                body={post.body}
                titleEn={post.titleEn}
                bodyEn={post.bodyEn}
                authorLabel={authorLabel(post, t)}
                sectionName={post.section.name}
                status={post.status ?? null}
                isPinned={post.isPinned}
                visibility={post.visibility}
                createdAt={post.createdAt}
                commentCount={post._count.comments}
                imageCount={post._count.images}
                isAdmin={isAdmin}
                lang={lang}
              />
            ))
          )}
        </div>
      </main>
    </div>
  );
}
