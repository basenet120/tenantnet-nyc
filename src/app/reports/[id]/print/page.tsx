import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { PrintRecord } from "@/components/print-record";
import { newYorkTime } from "@/lib/audit-log";
import { getSession, sessionBuildingId, signedOutPath } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { getAppStrings } from "@/lib/get-app-strings";
import { agentText, roleText, senderText } from "@/lib/report-wording";
import { readReport } from "@/lib/reports";
import { getSiteUrl } from "@/lib/site-url";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getAppStrings();
  return { title: t("print_report_heading") };
}

/**
 * A sent report as a record to print: what was sent, to whom and when, and what has
 * happened to it since, on one light page that the browser prints or saves as a PDF.
 *
 * Whoever may read the report may print it, and readReport() decides that: its sender, the
 * tenant rep, a system admin inside the building. The thread the tenant rep filed it under
 * is not printed: it is the rep's own filing, and names other senders' reports.
 */
export default async function ReportPrintPage({ params }: { params: Promise<{ id: string }> }) {
  const session = await getSession();
  if (!session) redirect(await signedOutPath());

  const { id } = await params;
  // A report the viewer may not see is not found: they are not told that it exists.
  const report = await readReport(session, id);
  if (!report) notFound();

  // A report is only ever read from inside its own building, so the viewer's is the report's.
  const buildingId = sessionBuildingId(session);
  const building = buildingId
    ? await prisma.building.findUnique({ where: { id: buildingId }, select: { name: true, address: true, borough: true, zip: true } })
    : null;

  const { t, lang, dir } = await getAppStrings();
  const when = (at: Date) => <time dateTime={at.toISOString()}>{newYorkTime(at, lang)}</time>;
  const copies = [report.copies.sender && t("report_copy_sender"), report.copies.tenantRep && t("report_copy_tenant_rep")].filter(Boolean);

  return (
    <PrintRecord
      t={t}
      dir={dir}
      heading={t("print_report_heading")}
      about={t("print_report_about")}
      building={building}
      back={{ href: `/reports/${report.id}`, label: t("print_back_report") }}
      address={{ label: t("print_address_report"), url: `${getSiteUrl()}/reports/${report.id}` }}
      printed={newYorkTime(new Date(), lang)}
      printedBy={session.type === "unit" ? t("print_by_unit") : roleText(session.role, t)}
    >
      <h2 className="print-record-title" dir="auto">
        {report.subject}
      </h2>
      <dl className="print-record-fields">
        <dt>{t("report_field_from")}</dt>
        <dd>{senderText(report.sender, t)}</dd>
        <dt>{t("report_field_to")}</dt>
        <dd dir="ltr">{report.recipient}</dd>
        <dt>{t("report_field_sent")}</dt>
        <dd>{when(report.createdAt)}</dd>
        <dt>{t("report_field_copies")}</dt>
        <dd>{copies.length > 0 ? copies.join(", ") : t("report_copy_none")}</dd>
        <dt>{t("print_status")}</dt>
        <dd>{t(`report_status_${report.status}`)}</dd>
      </dl>

      <h2>{t("print_message")}</h2>
      {/* As it was written: a report is sent in the sender's words and kept in them. */}
      <div className="print-record-text" dir="auto">
        {report.message}
      </div>

      {report.tracked && (
        <>
          <h2>{t("report_tracking_title")}</h2>
          <dl className="print-record-fields">
            <dt>{t("report_tracking_opens")}</dt>
            <dd>{report.opens.count}</dd>
            <dt>{t("report_tracking_first")}</dt>
            <dd>{report.opens.first ? when(report.opens.first) : t("report_tracking_never")}</dd>
            <dt>{t("report_tracking_last")}</dt>
            <dd>{report.opens.last ? when(report.opens.last) : t("report_tracking_never")}</dd>
            <dt>{t("report_tracking_clicks")}</dt>
            <dd>{report.opens.clicks}</dd>
          </dl>
          {/* Never the numbers without the note: an open is not proof that a person read the email. */}
          <p className="print-record-note">{t("report_tracking_note")}</p>
        </>
      )}

      <h2>{t("report_timeline")}</h2>
      <ol className="print-record-lines">
        {report.timeline.map((entry, index) => (
          <li key={index}>
            {when(entry.at)}
            {entry.kind === "sent" && (
              <p>
                <strong>{t("report_timeline_sent")}</strong>
              </p>
            )}
            {entry.kind === "status" && (
              <p>
                <strong>{entry.by === "unit" ? t("report_timeline_by_sender") : roleText(entry.by, t)}</strong>: {t("report_timeline_marked")}{" "}
                {t(`report_status_${entry.to}`)}
              </p>
            )}
            {(entry.kind === "open" || entry.kind === "click") && (
              <>
                <p>
                  <strong>{entry.kind === "open" ? t("report_timeline_open") : t("report_timeline_click")}</strong>
                </p>
                {entry.kind === "click" && <p dir="ltr">{entry.url}</p>}
                <p>
                  {agentText(entry.agent, t)} · {entry.region ? `${t("report_region")}: ${entry.region}` : t("report_region_unknown")}
                </p>
              </>
            )}
          </li>
        ))}
      </ol>
    </PrintRecord>
  );
}
