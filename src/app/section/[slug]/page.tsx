import type { Metadata } from "next";
import { redirect, notFound } from "next/navigation";
import Link from "next/link";
import { getSession, sessionBuildingId, signedOutPath, type SessionData } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { MutualAidLinks, RESOURCES_PATH, SKILLS_PATH } from "@/components/mutual-aid-links";
import styles from "@/components/mutual-aid.module.css";
import { PostCard } from "@/components/post-card";
import { TenantOnlyNotice } from "@/components/tenant-only-notice";
import { PostStatus } from "@/generated/prisma/client";
import { type RoleSide } from "@/lib/permissions";
import { postVisibilityWhere, sectionVisibilityWhere } from "@/lib/post-filters";
import { postLevelsFor } from "@/lib/post-input";
import { roleText } from "@/lib/role-wording";
import { getAppStrings, type AppStrings } from "@/lib/get-app-strings";
import { refuses, titled } from "@/lib/page-title";

const STATUS_OPTIONS = ["all", "reported", "acknowledged", "fixed", "unresolved"] as const;

type Translate = (key: keyof AppStrings) => string;

// An admin's post is signed with the role it was written in (authorRole, authorSide).
function authorLabel(post: { admin: { email: string; name: string | null } | null; unit: { label: string } | null; authorRole: string | null; authorSide: RoleSide | null }, t: Translate) {
  if (post.admin) {
    const role = roleText(post.authorRole ?? "", t, post.authorSide ?? undefined);
    return post.admin.name ? `${post.admin.name} (${role})` : role;
  }
  if (post.unit) return `${t("common_unit")} ${post.unit.label}`;
  return t("post_unknown_author");
}

function roleBadgeLabel(session: NonNullable<Awaited<ReturnType<typeof getSession>>>, t: Translate) {
  if (session.type === "unit") return `${t("common_unit")} ${session.unitLabel}`;
  return roleText(session.role, t, session.side);
}

/**
 * The section at `slug` in the building the session is in, through the rule for sections: a
 * tenant-only one is not found by a management rep, exactly as one that does not exist.
 */
async function sectionAt(session: NonNullable<SessionData>, slug: string) {
  const buildingId = sessionBuildingId(session);
  return buildingId ? prisma.section.findFirst({ where: { AND: [{ buildingId, slug }, sectionVisibilityWhere(session)] } }) : null;
}

/** The words of the address, as in the breadcrumb, for whoever is shown the section. */
export async function generateMetadata(address: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  if (await refuses((session, { slug }) => sectionAt(session, slug), address)) return titled("not_found_title")();
  return { title: (await address.params).slug.replace(/-/g, " ") };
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

  if (!sessionBuildingId(session)) redirect("/admin/system");

  const { t, lang } = await getAppStrings();
  const { slug } = await params;
  const { status } = await searchParams;

  const section = await sectionAt(session, slug);

  if (!section) {
    notFound();
  }

  // A mutual-aid section has no status workflow: no filter, whatever the address asks for.
  const statusFilter =
    !section.mutualAid && status && status !== "all" && Object.values(PostStatus).includes(status as PostStatus)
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
      admin: { select: { email: true, name: true } },
      _count: { select: { comments: true, images: true } },
    },
    orderBy: [{ isPinned: "desc" }, { createdAt: "desc" }],
  });

  return (
    <div className="min-h-dvh">
      {/* Header */}
      <header className={`border-b-2 px-5 sm:px-6 py-5 ${section.mutualAid ? "border-sage" : "border-[var(--color-border)]"}`}>
        <div className="container-narrow flex items-center gap-4">
          <Link
            href="/dashboard"
            className="text-[var(--color-text-secondary)] hover:text-offwhite transition-colors"
            aria-label={t("nav_back_dashboard")}
          >
            <svg
              xmlns="http://www.w3.org/2000/svg"
              className="h-5 w-5 rtl:-scale-x-100"
              viewBox="0 0 20 20"
              fill="currentColor"
              aria-hidden="true"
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
          {/* On a phone the title needs the width: the sage line under it says the same. The
              wrapper hides it, because a utility cannot undo the display of .badge. */}
          {section.mutualAid && (
            <span className="hidden sm:block shrink-0">
              <span className="badge badge-sage">{t("mutual_aid_badge")}</span>
            </span>
          )}
        </div>
      </header>

      <div className="container-narrow py-8">
        {/* What a mutual-aid section is for, and the ways to the directory and the list. A
            management rep never gets this far: the section is tenant-only. */}
        {section.mutualAid && (
          <div className={`${styles.band} mb-8`}>
            <p className="text-sm text-offwhite">{t("mutual_aid_intro")}</p>
            <MutualAidLinks
              className="mt-5"
              label={t("mutual_aid_more_label")}
              ways={[
                { href: SKILLS_PATH, title: t("skills_title"), description: t("skills_link_desc") },
                { href: RESOURCES_PATH, title: t("resources_title"), description: t("resources_link_desc") },
              ]}
            />
          </div>
        )}

        {/* Who cannot read this section, and what that does not protect against. */}
        {section.tenantOnly && (
          <TenantOnlyNotice className="mb-8" badge={t("tenant_only_badge")} notice={t("tenant_only_notice")} discovery={t("tenant_only_discovery")} />
        )}

        {/* Status filter pills. Never in a mutual-aid section: it cannot track issues. */}
        {section.hasIssueTracking && (
          <nav aria-label={t("a11y_status_filter")} className="flex flex-wrap gap-2 pb-6">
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
                  aria-current={isActive ? "true" : undefined}
                  // The site's link colour is in no layer, and would win over a class.
                  style={isActive ? { color: "var(--color-offwhite)" } : undefined}
                  className={`px-4 py-2 text-xs font-display uppercase tracking-[0.08em] border-2 whitespace-nowrap no-underline transition-colors ${
                    isActive
                      ? "bg-terracotta-fill border-terracotta text-offwhite"
                      : "bg-transparent border-[var(--color-border)] text-[var(--color-text-secondary)] hover:border-[var(--color-border-light)]"
                  }`}
                >
                  {t(`section_${option}` as "section_all" | "section_reported" | "section_acknowledged" | "section_fixed" | "section_unresolved")}
                </Link>
              );
            })}
          </nav>
        )}

        {/* New Post button, for whoever may post (a management rep reads and comments; POST /api/posts refuses it) */}
        {postLevelsFor(session).length > 0 && (
          <Link
            href={`/new-post?section=${slug}`}
            className={`btn w-full mb-8 no-underline ${section.mutualAid ? styles.button : "btn-primary"}`}
          >
            {section.mutualAid ? t("mutual_aid_new_post") : t("section_new_post")}
          </Link>
        )}

        {/* Post list */}
        <h2 className="sr-only">{t("a11y_posts")}</h2>
        <div className="space-y-3">
          {posts.length === 0 ? (
            <div className="text-center py-16">
              <p className="text-[var(--color-text-secondary)] text-sm">
                {section.mutualAid ? t("mutual_aid_no_posts") : t("section_no_posts")}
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
                language={post.language}
                authorLabel={authorLabel(post, t)}
                sectionName={post.section.name}
                status={section.mutualAid ? null : (post.status ?? null)}
                mutualAid={section.mutualAid}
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
      </div>
    </div>
  );
}
