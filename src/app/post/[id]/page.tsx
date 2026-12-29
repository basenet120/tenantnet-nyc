import { redirect, notFound } from "next/navigation";
import Link from "next/link";
import { canReadAuditLog } from "@/lib/audit-log";
import { getSession, sessionBuildingId, signedOutPath } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { StatusBadge } from "@/components/status-badge";
import { CommentForm } from "@/components/comment-form";
import { DraftActions } from "@/components/draft-actions";
import { ModerationToolbar } from "@/components/moderation-toolbar";
import { TenantOnlyNotice } from "@/components/tenant-only-notice";
import { TranslatedText } from "@/components/translated-text";
import { getAppStrings, type AppStrings } from "@/lib/get-app-strings";
import { newYorkDay } from "@/lib/new-york-time";
import { can, type RoleSide } from "@/lib/permissions";
import { canViewPost, postVisibilityWhere } from "@/lib/post-filters";
import { roleText } from "@/lib/role-wording";
import { uploadedImageUrl } from "@/lib/uploads";
import { titled } from "@/lib/page-title";

export const generateMetadata = titled("breadcrumb_post", (session, { id }) => canViewPost(session, id));

type Translate = (key: keyof AppStrings) => string;

/** An admin who wrote a post or a comment, by the role it was signed with, and by name before it when the account has one. */
function roleLabel(written: { admin: { name: string | null } | null; authorRole: string | null; authorSide: RoleSide | null }, t: Translate) {
  const tag = roleText(written.authorRole ?? "", t, written.authorSide ?? undefined);
  return written.admin?.name ? `${written.admin.name} (${tag})` : tag;
}

// Nobody wrote down what a photo shows, and there is no field for it: the text says whose photo
// it is and that it has no description, rather than guess.
function photoText(t: Translate, index: number, total: number, author: string) {
  return t("photo_alt").replace("{number}", String(index + 1)).replace("{total}", String(total)).replace("{author}", () => author);
}

export default async function PostPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const session = await getSession();
  if (!session || (session.type !== "unit" && session.type !== "admin")) {
    redirect(await signedOutPath());
  }
  const isAdmin = session.type === "admin";
  const canModerate = can(session, "moderate");
  // A unit comments on what it can open; an admin with a role that holds "comment".
  const canComment = !isAdmin || can(session, "comment");

  const { t, lang } = await getAppStrings();
  const { id } = await params;

  // A post the viewer may not see is not found: postVisibilityWhere decides, as everywhere.
  const post = await prisma.post.findFirst({
    where: { AND: [{ id }, postVisibilityWhere(session)] },
    include: {
      section: true,
      unit: { select: { label: true } },
      admin: { select: { email: true, name: true } },
      images: { orderBy: { createdAt: "asc" } },
      // The units a post is addressed to, by label: whoever may open the post is shown who
      // else can read it, and what they write under it.
      recipients: { select: { unit: { select: { label: true } } }, orderBy: [{ unit: { floor: "asc" } }, { unit: { letter: "asc" } }] },
      comments: {
        include: {
          unit: { select: { label: true } },
          admin: { select: { email: true, name: true } },
          images: { orderBy: { createdAt: "asc" } },
        },
        orderBy: { createdAt: "asc" },
      },
    },
  });

  if (!post) notFound();

  // Image URLs were once stored unchecked. Show only files in this project's Blob store:
  // any other address would report every reader to whoever posted it.
  const ownImages = <T extends { url: string }>(images: T[]) => images.filter((image) => uploadedImageUrl(image.url) !== null);
  const postImages = ownImages(post.images);

  // Only the unit that wrote a draft is shown it: postVisibilityWhere above has seen to that.
  const isDraft = post.visibility === "draft";
  // Whoever has a print view (readPostHistory() in src/lib/audit-log.ts): the tenant side,
  // from inside the building, once the post is posted. Anyone else would follow the link to a 404.
  const hasPrintView = canReadAuditLog(session) && sessionBuildingId(session) !== null && !isDraft;
  const sharedWith = post.visibility === "units" ? post.recipients.map(({ unit }) => `${t("common_unit")} ${unit.label}`).join(", ") : "";

  const authorLabelText = post.admin
    ? roleLabel(post, t)
    : post.unit
      ? `${t("common_unit")} ${post.unit.label}`
      : t("post_unknown_author");
  const commentAuthor = (comment: (typeof post.comments)[number]) =>
    comment.admin ? roleLabel(comment, t) : comment.unit ? `${t("common_unit")} ${comment.unit.label}` : t("post_unknown_author");

  return (
    <div className="min-h-dvh">
      {/* Header */}
      <header className="border-b-2 border-[var(--color-border)] px-5 sm:px-6 py-5">
        <div className="container-narrow flex flex-wrap items-center gap-4">
          <Link
            href={`/section/${post.section.slug}`}
            className="text-[var(--color-text-secondary)] hover:text-offwhite transition-colors"
            aria-label={t("nav_back_section")}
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
          <h1 className="font-display text-lg uppercase tracking-tight text-offwhite min-w-0 flex-1 basis-40">
            {post.section.name}
          </h1>
          {hasPrintView && (
            <Link href={`/post/${post.id}/print`} className="btn btn-outline btn-sm no-underline">
              {t("print_view")}
            </Link>
          )}
        </div>
      </header>

      <div className="container-narrow py-8">
        {isDraft && (
          <div className="mb-6 border-2 border-[var(--color-border)] bg-[var(--color-charcoal-light)] p-4">
            <p className="text-sm text-offwhite">{t("post_draft_notice")}</p>
            <div className="mt-4 flex flex-wrap items-center gap-3">
              <Link href={`/new-post?draft=${post.id}`} className="btn btn-primary btn-sm no-underline">
                {t("post_draft_edit")}
              </Link>
              <DraftActions postId={post.id} />
            </div>
          </div>
        )}

        {/* Post */}
        <article
          className="card"
          style={{
            backgroundColor: "var(--color-surface)",
            color: "var(--color-text-on-surface)",
          }}
        >
          <div className="mb-4">
            <TranslatedText
              as="h2"
              className="font-display text-xl sm:text-2xl uppercase leading-tight"
              text={post.titleEn || post.title}
              lang={lang}
              textLang={post.titleEn ? "en" : post.language}
              sourceType="post_title"
              sourceId={post.id}
            />
            <div className="mt-2 flex flex-wrap items-center gap-3 text-xs" style={{ color: "var(--color-charcoal-lighter)" }}>
              <span className="font-semibold">{authorLabelText}</span>
              <span aria-hidden="true">|</span>
              <time dateTime={post.createdAt.toISOString()}>
                {newYorkDay(post.createdAt, lang)}
              </time>
              {post.isPinned && (
                <span className="badge badge-amber">{t("post_pinned")}</span>
              )}
              {post.status && <StatusBadge status={post.status} t={t} />}
              {post.visibility !== "building" && (
                <span className="badge badge-muted flex items-center gap-1">
                  <svg xmlns="http://www.w3.org/2000/svg" className="h-3 w-3" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
                    <path fillRule="evenodd" d="M5 9V7a5 5 0 0110 0v2a2 2 0 012 2v5a2 2 0 01-2 2H5a2 2 0 01-2-2v-5a2 2 0 012-2zm8-2v2H7V7a3 3 0 016 0z" clipRule="evenodd" />
                  </svg>
                  {t(`level_${post.visibility}`)}
                </span>
              )}
            </div>
            {sharedWith && (
              <p className="mt-2 text-xs" style={{ color: "var(--color-charcoal-lighter)" }}>
                {`${t("post_shared_with")}: ${sharedWith}`}
              </p>
            )}
          </div>

          <TranslatedText
            as="div"
            className="text-sm whitespace-pre-wrap leading-relaxed"
            text={post.bodyEn || post.body}
            lang={lang}
            textLang={post.bodyEn ? "en" : post.language}
            sourceType="post_body"
            sourceId={post.id}
          />

          {/* Post images */}
          {postImages.length > 0 && (
            <div className="mt-5 flex flex-wrap gap-3">
              {postImages.map((image, index) => (
                <a
                  key={image.id}
                  href={image.url}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {/* eslint-disable-next-line @next/next/no-img-element -- next/image would pass tenants' photos through Vercel's image optimizer: billed usage, and another place the photos go. */}
                  <img
                    src={image.url}
                    alt={photoText(t, index, postImages.length, authorLabelText)}
                    className="h-24 w-24 border-2 border-[var(--color-border)] object-cover hover:opacity-80 transition-opacity"
                  />
                </a>
              ))}
            </div>
          )}
        </article>

        {/* Moderation Toolbar (for a role that moderates: the tenant rep, a system admin) */}
        {canModerate && (
          <ModerationToolbar
            postId={post.id}
            isPinned={post.isPinned}
            status={post.status}
            hasIssueTracking={post.section.hasIssueTracking}
          />
        )}

        {/* Comments */}
        <section className="mt-8">
          <h2 className="section-label">
            {post.comments.length}{" "}
            {post.comments.length === 1 ? t("post_comment") : t("post_comments")}
          </h2>

          {post.comments.length > 0 && (
            <div className="space-y-3 mb-8">
              {post.comments.map((comment) => (
                <div
                  key={comment.id}
                  className="card-dark"
                >
                  <div className="flex items-center gap-2 text-xs text-[var(--color-text-secondary)] mb-2">
                    <span className="font-display uppercase tracking-wide text-offwhite">
                      {commentAuthor(comment)}
                    </span>
                    <span aria-hidden="true">|</span>
                    <time dateTime={comment.createdAt.toISOString()}>
                      {newYorkDay(comment.createdAt, lang)}
                    </time>
                  </div>
                  <TranslatedText
                    as="p"
                    className="text-sm text-offwhite whitespace-pre-wrap leading-relaxed"
                    text={comment.bodyEn || comment.body}
                    lang={lang}
                    textLang={comment.bodyEn ? "en" : comment.language}
                    sourceType="comment_body"
                    sourceId={comment.id}
                  />
                  {ownImages(comment.images).length > 0 && (
                    <div className="mt-3 flex flex-wrap gap-3">
                      {ownImages(comment.images).map((image, index, images) => (
                        <a
                          key={image.id}
                          href={image.url}
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          {/* eslint-disable-next-line @next/next/no-img-element -- As for the post's images above. */}
                          <img
                            src={image.url}
                            alt={photoText(t, index, images.length, commentAuthor(comment))}
                            className="h-20 w-20 border-2 border-[var(--color-border)] object-cover hover:opacity-80 transition-opacity"
                          />
                        </a>
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}

          {/* Whoever writes a comment here is told who cannot read it, and what that does not protect against. */}
          {post.section.tenantOnly && (
            <TenantOnlyNotice className="mb-6" badge={t("tenant_only_badge")} notice={t("tenant_only_notice")} discovery={t("tenant_only_discovery")} />
          )}

          {/* A draft takes no comments: POST /api/comments refuses one, as it refuses a role that does not comment. */}
          {!isDraft && canComment && <CommentForm postId={post.id} />}
        </section>
      </div>
    </div>
  );
}
