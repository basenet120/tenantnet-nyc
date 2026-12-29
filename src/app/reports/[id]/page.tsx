import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { ReportStatusBadge } from "@/components/report-status-badge";
import { ReportStatusControl } from "@/components/report-status-control";
import { newYorkTime } from "@/lib/audit-log";
import { getSession, signedOutPath } from "@/lib/auth";
import { getAppStrings } from "@/lib/get-app-strings";
import { agentText, roleText, senderText } from "@/lib/report-wording";
import { readReport } from "@/lib/reports";
import { titled } from "@/lib/page-title";

export const generateMetadata = titled("breadcrumb_report", (session, { id }) => readReport(session, id));

/**
 * One sent report: what was sent, to whom and when, and what has happened to it since.
 * Whether the viewer may see it, and what they are shown, is decided by readReport().
 */
export default async function ReportPage({ params }: { params: Promise<{ id: string }> }) {
  const session = await getSession();
  if (!session) redirect(await signedOutPath());

  const { id } = await params;
  // A report the viewer may not see is not found: they are not told that it exists.
  const report = await readReport(session, id);
  if (!report) notFound();

  const { t, lang, dir } = await getAppStrings();
  const sender = senderText(report.sender, t);
  const copies = [report.copies.sender && t("report_copy_sender"), report.copies.tenantRep && t("report_copy_tenant_rep")].filter(Boolean);

  return (
    <div className="min-h-dvh" dir={dir}>
      <header className="border-b-2 border-[var(--color-border)] px-5 sm:px-6 py-5">
        <div className="container-narrow flex flex-wrap items-center gap-4">
          <Link href="/reports" className="text-[var(--color-text-secondary)] hover:text-offwhite transition-colors" aria-label={t("reports_title")}>
            <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5 rtl:-scale-x-100" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
              <path
                fillRule="evenodd"
                d="M9.707 16.707a1 1 0 01-1.414 0l-6-6a1 1 0 010-1.414l6-6a1 1 0 011.414 1.414L5.414 9H17a1 1 0 110 2H5.414l4.293 4.293a1 1 0 010 1.414z"
                clipRule="evenodd"
              />
            </svg>
          </Link>
          <h1 className="font-display text-lg uppercase tracking-tight text-offwhite min-w-0 flex-1 basis-40">{t("reports_title")}</h1>
          <Link href={`/reports/${report.id}/print`} className="btn btn-outline btn-sm no-underline">
            {t("print_view")}
          </Link>
        </div>
      </header>

      <div className="container-narrow py-8">
        <article className="card" style={{ backgroundColor: "var(--color-surface)", color: "var(--color-text-on-surface)" }}>
          <div className="flex flex-wrap items-center gap-3">
            <ReportStatusBadge status={report.status} t={t} />
            {report.thread && (
              <span className="badge badge-muted">
                {t("reports_thread_label")}: {report.thread.title}
              </span>
            )}
          </div>
          <h2 className="mt-3 font-display text-xl sm:text-2xl uppercase leading-tight">{report.subject}</h2>
          <dl className="mt-4 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-xs" style={{ color: "var(--color-charcoal-lighter)" }}>
            <dt className="font-semibold">{t("report_field_from")}</dt>
            <dd>{sender}</dd>
            <dt className="font-semibold">{t("report_field_to")}</dt>
            <dd className="break-all">{report.recipient}</dd>
            <dt className="font-semibold">{t("report_field_sent")}</dt>
            <dd>
              <time dateTime={report.createdAt.toISOString()}>{newYorkTime(report.createdAt, lang)}</time>
            </dd>
            <dt className="font-semibold">{t("report_field_copies")}</dt>
            <dd>{copies.length > 0 ? copies.join(", ") : t("report_copy_none")}</dd>
          </dl>
          {/* As it was written: a report is sent in the sender's words and shown in them. */}
          <div className="mt-6 whitespace-pre-wrap break-words text-[0.9375rem] leading-relaxed" dir="auto">
            {report.message}
          </div>
        </article>
        <p className="mt-3 text-xs text-[var(--color-text-secondary)]">{t("report_kept_note")}</p>

        <ReportStatusControl reportId={report.id} status={report.status} />

        {report.tracked && (
          <section className="mt-10">
            <h2 className="section-label">{t("report_tracking_title")}</h2>
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm text-offwhite">
              <dt className="text-[var(--color-text-secondary)]">{t("report_tracking_opens")}</dt>
              <dd>{report.opens.count}</dd>
              <dt className="text-[var(--color-text-secondary)]">{t("report_tracking_first")}</dt>
              <dd>{report.opens.first ? newYorkTime(report.opens.first, lang) : t("report_tracking_never")}</dd>
              <dt className="text-[var(--color-text-secondary)]">{t("report_tracking_last")}</dt>
              <dd>{report.opens.last ? newYorkTime(report.opens.last, lang) : t("report_tracking_never")}</dd>
              <dt className="text-[var(--color-text-secondary)]">{t("report_tracking_clicks")}</dt>
              <dd>{report.opens.clicks}</dd>
            </dl>
            <p className="mt-4 border-2 border-[var(--color-border)] bg-[var(--color-charcoal-light)] p-4 text-xs text-[var(--color-text-secondary)]">
              {t("report_tracking_note")}
            </p>
          </section>
        )}

        <section className="mt-10">
          <h2 className="section-label">{t("report_timeline")}</h2>
          <p className="text-xs text-[var(--color-text-secondary)] mb-4">{t("audit_times")}</p>
          <ol className="divide-y divide-[var(--color-border)] border-y border-[var(--color-border)]">
            {report.timeline.map((entry, index) => (
              <li key={index} className="py-3">
                <time dateTime={entry.at.toISOString()} className="text-xs font-mono text-[var(--color-text-secondary)]">
                  {newYorkTime(entry.at, lang)}
                </time>
                {entry.kind === "sent" && <p className="mt-1 text-sm font-semibold text-offwhite">{t("report_timeline_sent")}</p>}
                {entry.kind === "status" && (
                  <p className="mt-1 flex flex-wrap items-center gap-2 text-sm text-offwhite">
                    <span className="badge badge-muted">{entry.by === "unit" ? t("report_timeline_by_sender") : roleText(entry.by, t)}</span>
                    <span className="font-semibold">{t("report_timeline_marked")}</span>
                    <ReportStatusBadge status={entry.to} t={t} />
                  </p>
                )}
                {(entry.kind === "open" || entry.kind === "click") && (
                  <>
                    <p className="mt-1 text-sm font-semibold text-offwhite">{entry.kind === "open" ? t("report_timeline_open") : t("report_timeline_click")}</p>
                    {entry.kind === "click" && <p className="mt-1 text-xs break-all text-[var(--color-text-secondary)]" dir="ltr">{entry.url}</p>}
                    <p className="mt-1 text-xs text-[var(--color-text-secondary)]">
                      {agentText(entry.agent, t)}
                      <span aria-hidden="true"> · </span>
                      {entry.region ? `${t("report_region")}: ${entry.region}` : t("report_region_unknown")}
                    </p>
                  </>
                )}
              </li>
            ))}
          </ol>
        </section>
      </div>
    </div>
  );
}
