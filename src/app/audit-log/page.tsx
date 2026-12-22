import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { TranslatedText } from "@/components/translated-text";
import { auditWording, canReadAuditLog, newYorkTime, readAuditLog } from "@/lib/audit-log";
import { getSession, sessionBuildingId, signedOutPath } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { getAppStrings } from "@/lib/get-app-strings";
import { titled } from "@/lib/page-title";

export const generateMetadata = titled("audit_title", canReadAuditLog);

/** The page asked for: 1 unless the address carries a plain page number. */
function pageNumber(value: string | string[] | undefined): number {
  return typeof value === "string" && /^[1-9]\d{0,5}$/.test(value) ? Number(value) : 1;
}

/**
 * The log of what the admins of the viewer's building did: read-only, for the tenant side.
 * Who is shown what is decided in src/lib/audit-log.ts; this page only words it.
 */
export default async function AuditLogPage({
  searchParams,
}: {
  searchParams: Promise<{ page?: string | string[] }>;
}) {
  const session = await getSession();
  if (!session) redirect(await signedOutPath());

  const page = pageNumber((await searchParams).page);
  const log = await readAuditLog(session, page);
  // A management rep is not told the page exists.
  if (!log) notFound();

  const { t, strings, lang, dir } = await getAppStrings();

  // A system admin who has entered no building reads the entries that belong to none.
  const buildingId = sessionBuildingId(session);
  const building = buildingId
    ? await prisma.building.findUnique({ where: { id: buildingId }, select: { name: true } })
    : null;

  return (
    <div className="min-h-dvh" dir={dir}>
      <header className="border-b-2 border-[var(--color-border)] px-5 sm:px-6 py-5">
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
          <div className="flex-1">
            <h1 className="font-display text-2xl uppercase tracking-tight text-offwhite">{t("audit_title")}</h1>
            <p className="text-xs uppercase tracking-[0.15em] text-[var(--color-text-secondary)] mt-0.5">
              {buildingId ? <bdi>{building?.name}</bdi> : t("audit_scope_system")}
            </p>
          </div>
        </div>
      </header>

      <div className="container-narrow py-8">
        <p className="text-sm text-[var(--color-text-secondary)] mb-1">{buildingId ? t("audit_intro") : t("audit_intro_system")}</p>
        <p className="text-xs text-[var(--color-text-secondary)] mb-8">{t("audit_times")}</p>

        {log.lines.length === 0 ? (
          <p className="text-sm text-[var(--color-text-secondary)] text-center py-12">{t("audit_empty")}</p>
        ) : (
          <ol className="divide-y divide-[var(--color-border)] border-y border-[var(--color-border)]">
            {log.lines.map((line) => {
              const { actor, action, detail } = auditWording(line, strings);
              return (
                <li key={line.id} className="py-4">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <span className="badge badge-muted">{actor}</span>
                    <time dateTime={line.at.toISOString()} className="text-xs font-mono text-[var(--color-text-secondary)]">
                      {newYorkTime(line.at, lang)}
                    </time>
                  </div>
                  <p className="mt-2 text-sm font-semibold text-offwhite">{action}</p>
                  {line.post && (
                    <p className="mt-1 text-sm">
                      <Link href={`/post/${line.post.id}`}>
                        {lang === "en" ? (
                          <span lang={line.post.language} dir="auto">{line.post.title}</span>
                        ) : (
                          <TranslatedText text={line.post.titleEn || line.post.title} lang={lang} textLang={line.post.titleEn ? "en" : line.post.language} sourceType="post_title" sourceId={line.post.id} />
                        )}
                      </Link>
                    </p>
                  )}
                  {detail && <p className="mt-1 text-xs text-[var(--color-text-secondary)]">{detail}</p>}
                  {!line.details && <p className="mt-1 text-xs italic text-[var(--color-text-secondary)]">{t("audit_details_private")}</p>}
                </li>
              );
            })}
          </ol>
        )}

        {(page > 1 || log.hasMore) && (
          <nav className="mt-8 flex items-center justify-between gap-4" aria-label={t("audit_title")}>
            {page > 1 ? (
              <Link href={page === 2 ? "/audit-log" : `/audit-log?page=${page - 1}`} className="btn btn-outline btn-sm no-underline">
                {t("audit_newer")}
              </Link>
            ) : (
              <span />
            )}
            <span className="text-xs uppercase tracking-[0.15em] text-[var(--color-text-secondary)]">
              {t("audit_page").replace("{page}", String(page))}
            </span>
            {log.hasMore ? (
              <Link href={`/audit-log?page=${page + 1}`} className="btn btn-outline btn-sm no-underline">
                {t("audit_older")}
              </Link>
            ) : (
              <span />
            )}
          </nav>
        )}
      </div>
    </div>
  );
}
