import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { PrintRecord } from "@/components/print-record";
import { TenantOnlyNotice } from "@/components/tenant-only-notice";
import type { Prisma } from "@/generated/prisma/client";
import { auditWording, newYorkTime, readPostHistory } from "@/lib/audit-log";
import { getSession, signedOutPath } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { getAppStrings, type AppStrings } from "@/lib/get-app-strings";
import { stampedRole, type RoleSide } from "@/lib/permissions";
import { postVisibilityWhere } from "@/lib/post-filters";
import { getSiteUrl } from "@/lib/site-url";
import { uploadedImageUrl } from "@/lib/uploads";

type Translate = (key: keyof AppStrings) => string;

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getAppStrings();
  return { title: t("print_post_heading") };
}

/**
 * A role on paper, from how it was written down (roleStamp() in permissions.ts): a built-in
 * role as the admin log words it, a defined role by the name it had, with its side when
 * that is management's.
 */
function roleOnPaper(stamp: string | null, side: RoleSide | null, t: Translate): string {
  const { key, name } = stampedRole(stamp ?? "");
  if (key) return t(`audit_value_${key}`);
  if (!name) return t("audit_value_unknown");
  return side === "management" ? t("role_on_management_side").replace("{role}", name) : name;
}

/** Who wrote a post or a comment: a unit by its label, an admin by the role it wrote in. Never a person. */
function authorText(by: { unit: { label: string } | null; adminId: string | null; authorRole: string | null; authorSide: RoleSide | null }, t: Translate): string {
  if (by.adminId) return roleOnPaper(by.authorRole, by.authorSide, t);
  return by.unit ? `${t("common_unit")} ${by.unit.label}` : t("post_unknown_author");
}

/** A language's name in the reader's language, worked out from its code. The code itself if it has none. */
function languageName(code: string, lang: string): string {
  try {
    return new Intl.DisplayNames([lang], { type: "language" }).of(code) ?? code;
  } catch {
    return code;
  }
}

const IMAGES = { orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: { id: true, url: true, createdAt: true } } satisfies Prisma.ImageFindManyArgs;
// Never a whole unit or admin row: a record names an apartment or a role, and nothing else.
const AUTHOR = { unit: { select: { label: true } }, adminId: true, authorRole: true, authorSide: true } satisfies Prisma.PostSelect;

/**
 * A post as a record to print: everything the site holds about it, on one light page that
 * the browser prints or saves as a PDF. Tenants take these to court and to city agencies.
 *
 * It is for the tenant side of the building. Whoever may read the building's admin log and
 * may open the post gets it; readPostHistory() asks both. A management rep reads none of
 * the log, so it has no print view, not even of a post it can read on the site. Who else
 * may see the post is not printed (its level, the units it names, a tenant-only section):
 * the paper leaves the building.
 */
export default async function PostPrintPage({ params }: { params: Promise<{ id: string }> }) {
  const session = await getSession();
  if (!session) redirect(await signedOutPath());

  const { id } = await params;
  // A post the viewer may not print is not found: they are not told that it exists.
  const history = await readPostHistory(session, id);
  if (!history) notFound();

  // A draft is not a post yet: nothing was posted, so there is no record of it to print.
  const post = await prisma.post.findFirst({
    where: { AND: [{ id, visibility: { not: "draft" } }, postVisibilityWhere(session)] },
    select: {
      id: true,
      title: true,
      titleEn: true,
      body: true,
      bodyEn: true,
      language: true,
      status: true,
      createdAt: true,
      updatedAt: true,
      building: { select: { name: true, address: true, borough: true, zip: true } },
      section: { select: { name: true, tenantOnly: true } },
      ...AUTHOR,
      images: IMAGES,
      comments: {
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: { id: true, body: true, bodyEn: true, language: true, createdAt: true, ...AUTHOR, images: IMAGES },
      },
    },
  });
  if (!post) notFound();

  const { t, strings, lang, dir } = await getAppStrings();
  const when = (at: Date) => <time dateTime={at.toISOString()}>{newYorkTime(at, lang)}</time>;
  const author = authorText(post, t);

  // Only files in this project's photo store are loaded, as on the post's own page: any
  // other address would report every reader to whoever posted it. A record says how many
  // it left out rather than pass for complete.
  const photos = (images: { id: string; url: string; createdAt: Date }[]) => {
    const own = images.filter((image) => uploadedImageUrl(image.url) !== null);
    return (
      <>
        {own.map((image, index) => (
          <figure key={image.id} className="print-record-photo">
            {/* eslint-disable-next-line @next/next/no-img-element -- next/image would pass tenants' photos through Vercel's image optimizer: billed usage, and another place the photos go. */}
            <img src={image.url} alt={t("photo_print_alt")} />
            <figcaption>
              {t("print_photo")
                .replace("{n}", String(index + 1))
                .replace("{total}", String(own.length))
                .replace("{time}", newYorkTime(image.createdAt, lang))}
            </figcaption>
          </figure>
        ))}
        {own.length < images.length && <p className="print-record-note">{t("print_photos_missing").replace("{n}", String(images.length - own.length))}</p>}
      </>
    );
  };

  // The English version the site stored when something was written in another language.
  const english = (written: { language: string }, parts: (string | null)[]) => {
    const stored = parts.filter((part): part is string => Boolean(part));
    if (written.language === "en" || stored.length === 0) return null;
    return (
      <div className="print-record-english">
        <p>
          <strong>{t("print_english")}</strong>
        </p>
        <p className="print-record-note">{t("print_english_note")}</p>
        {stored.map((part, index) => (
          <p key={index} className="print-record-text" lang="en" dir="ltr">
            {part}
          </p>
        ))}
      </div>
    );
  };

  return (
    <PrintRecord
      t={t}
      dir={dir}
      heading={t("print_post_heading")}
      about={t("print_post_about")}
      building={post.building}
      back={{ href: `/post/${post.id}`, label: t("print_back_post") }}
      address={{ label: t("print_address_post"), url: `${getSiteUrl()}/post/${post.id}` }}
      printed={newYorkTime(new Date(), lang)}
      printedBy={session.type === "unit" ? t("print_by_unit") : roleOnPaper(session.role, session.side, t)}
      // Said wherever someone reads in a tenant-only section, and here on screen only.
      screenNote={
        post.section.tenantOnly && <TenantOnlyNotice badge={t("tenant_only_badge")} notice={t("tenant_only_notice")} discovery={t("tenant_only_discovery")} />
      }
    >
      <h2 className="print-record-title" lang={post.language} dir="auto">
        {post.title}
      </h2>
      <dl className="print-record-fields">
        <dt>{t("print_section")}</dt>
        <dd dir="auto">{post.section.name}</dd>
        <dt>{t("print_author")}</dt>
        <dd>{author}</dd>
        <dt>{t("print_created")}</dt>
        <dd>{when(post.createdAt)}</dd>
        <dt>{t("print_updated")}</dt>
        <dd>{when(post.updatedAt)}</dd>
        <dt>{t("print_language")}</dt>
        <dd>{languageName(post.language, lang)}</dd>
        {post.status && (
          <>
            <dt>{t("print_status")}</dt>
            <dd>{t(`audit_value_${post.status}`)}</dd>
          </>
        )}
      </dl>

      <h2>{t("print_text")}</h2>
      <div className="print-record-text" lang={post.language} dir="auto">
        {post.body}
      </div>
      {english(post, [post.titleEn, post.bodyEn])}

      {post.images.length > 0 && (
        <>
          <h2>{t("print_photos")}</h2>
          {photos(post.images)}
        </>
      )}

      <h2>{t("print_history")}</h2>
      <p className="print-record-note">{t("print_history_note")}</p>
      <ol className="print-record-lines">
        <li>
          {when(post.createdAt)}
          <p>
            <strong>{author}</strong>: {t("print_history_posted")}
          </p>
        </li>
        {history.map((line) => {
          const { actor, action, detail } = auditWording(line, strings);
          return (
            <li key={line.id}>
              {when(line.at)}
              <p>
                <strong>{actor}</strong>: {action}
              </p>
              {detail && <p>{detail}</p>}
            </li>
          );
        })}
      </ol>

      <h2>
        {t("print_comments")} ({post.comments.length})
      </h2>
      {post.comments.length === 0 ? (
        <p>{t("print_comments_none")}</p>
      ) : (
        <ol className="print-record-lines">
          {post.comments.map((comment) => (
            <li key={comment.id}>
              <p className="print-record-when">
                <strong>{authorText(comment, t)}</strong> · {when(comment.createdAt)}
              </p>
              <div className="print-record-text" lang={comment.language} dir="auto">
                {comment.body}
              </div>
              {english(comment, [comment.bodyEn])}
              {photos(comment.images)}
            </li>
          ))}
        </ol>
      )}
    </PrintRecord>
  );
}
