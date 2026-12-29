import type { ReportStatus } from "@/generated/prisma/client";
import type { AppStrings } from "@/lib/get-app-strings";

const STYLES: Record<ReportStatus, string> = {
  sent: "badge-muted",
  opened: "badge-amber",
  replied: "badge-terracotta",
  resolved: "badge-sage",
  unresolved: "badge-danger",
};

/** Where a sent report stands, worded by the string "report_status_<status>". */
export function ReportStatusBadge({ status, t }: { status: ReportStatus; t: (key: keyof AppStrings) => string }) {
  return <span className={`badge ${STYLES[status]}`}>{t(`report_status_${status}`)}</span>;
}
