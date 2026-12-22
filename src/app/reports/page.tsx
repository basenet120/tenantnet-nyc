import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { ReportStatusBadge } from "@/components/report-status-badge";
import { ReportThreadControl } from "@/components/report-thread-control";
import { newYorkTime } from "@/lib/audit-log";
import { getSession, sessionBuildingId, signedOutPath } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { getAppStrings } from "@/lib/get-app-strings";
import { senderText } from "@/lib/report-wording";
import { canSeeReports, listReports, listReportThreads, REPORT_LIST_LIMIT, type ReportSummary, type ReportThreadName } from "@/lib/reports";
import { titled } from "@/lib/page-title";

export const generateMetadata = titled("reports_title", canSeeReports);

const STATUSES = ["sent", "opened", "replied", "resolved", "unresolved"] as const;

/**
 * The sent reports the viewer may see. For a unit, its own. For the tenant rep and a system
 * admin inside the building, the building's inbox: every report, with the threads the
 * tenant rep has put them in. Which reports those are is decided in src/lib/reports.ts.
 */
export default async function ReportsPage() {
  const session = await getSession();
  if (!session) redirect(await signedOutPath());
  // A management rep is not told the page exists.
  if (!canSeeReports(session)) notFound();
  const buildingId = sessionBuildingId(session);
  // A system admin reads a building's reports after entering it, never every building's.
  if (!buildingId) redirect("/admin/system");

  const [reports, threads, building, { t, lang, dir }] = await Promise.all([
    listReports(session),
    listReportThreads(session),
    prisma.building.findUnique({ where: { id: buildingId }, select: { name: true } }),
    getAppStrings(),
  ]);
  const isInbox = session.type === "admin";
  const inThread = (thread: ReportThreadName) => reports.filter((report) => report.thread?.id === thread.id);
  const unthreaded = reports.filter((report) => !report.thread);

  const row = (report: ReportSummary) => (
    <li key={report.id} className="py-4">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <ReportStatusBadge status={report.status} t={t} />
        <time dateTime={report.createdAt.toISOString()} className="text-xs font-mono text-[var(--color-text-secondary)]">
          {newYorkTime(report.createdAt, lang)}
        </time>
      </div>
      <p className="mt-2 text-sm font-semibold">
        <Link href={`/reports/${report.id}`}>{report.subject}</Link>
      </p>
      <p className="mt-1 text-xs text-[var(--color-text-secondary)]">
        {isInbox && (
          <>
            {t("report_field_from")}: <span className="text-offwhite">{senderText(report.sender, t)}</span>
            <span aria-hidden="true"> · </span>
          </>
        )}
        {t("report_field_to")}: <span className="text-offwhite">{report.recipient}</span>
      </p>
      {isInbox && <ReportThreadControl reportId={report.id} subject={report.subject} threadId={report.thread?.id ?? null} threads={threads} />}
    </li>
  );

  return (
    <div className="min-h-dvh" dir={dir}>
      <header className="border-b-2 border-[var(--color-border)] px-5 sm:px-6 py-5">
        <div className="container-narrow flex flex-wrap items-center gap-4">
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
          <div className="min-w-0 flex-1 basis-40">
            <h1 className="font-display text-2xl uppercase tracking-tight text-offwhite">{t("reports_title")}</h1>
            <p className="text-xs uppercase tracking-[0.15em] text-[var(--color-text-secondary)] mt-0.5"><bdi>{building?.name}</bdi></p>
          </div>
          <Link href="/send-report" className="btn btn-outline btn-sm no-underline">
            {t("reports_send")}
          </Link>
        </div>
      </header>

      <div className="container-narrow py-8">
        <p className="text-sm text-[var(--color-text-secondary)] mb-1">{isInbox ? t("reports_intro_inbox") : t("reports_intro_unit")}</p>
        <p className="text-xs text-[var(--color-text-secondary)] mb-8">{t("audit_times")}</p>

        {reports.length === 0 ? (
          <p className="text-sm text-[var(--color-text-secondary)] text-center py-12">{t("reports_empty")}</p>
        ) : isInbox ? (
          <>
            <ul className="mb-8 flex flex-wrap gap-x-5 gap-y-2">
              {STATUSES.map((status) => (
                <li key={status} className="flex items-center gap-2 text-sm text-offwhite">
                  <ReportStatusBadge status={status} t={t} />
                  {reports.filter((report) => report.status === status).length}
                </li>
              ))}
            </ul>
            <p className="text-xs text-[var(--color-text-secondary)] mb-8">{t("reports_thread_help")}</p>

            {threads.length > 0 && (
              <section className="mb-10">
                <h2 className="section-label">{t("reports_threads")}</h2>
                <div className="space-y-6">
                  {threads.map((thread) => (
                    <div key={thread.id} className="border-2 border-[var(--color-border)] px-4">
                      <h3 className="pt-4 font-display text-base uppercase tracking-tight text-offwhite">
                        {thread.title} <span className="text-[var(--color-text-secondary)]">({inThread(thread).length})</span>
                      </h3>
                      <ul className="divide-y divide-[var(--color-border)]">{inThread(thread).map(row)}</ul>
                    </div>
                  ))}
                </div>
              </section>
            )}

            {unthreaded.length > 0 && (
              <section>
                <h2 className="section-label">{t("reports_unthreaded")}</h2>
                <ul className="divide-y divide-[var(--color-border)] border-y border-[var(--color-border)]">{unthreaded.map(row)}</ul>
              </section>
            )}
          </>
        ) : (
          <ul className="divide-y divide-[var(--color-border)] border-y border-[var(--color-border)]">{reports.map(row)}</ul>
        )}

        {reports.length >= REPORT_LIST_LIMIT && <p className="mt-6 text-xs text-[var(--color-text-secondary)]">{t("reports_limit_note")}</p>}
      </div>
    </div>
  );
}
