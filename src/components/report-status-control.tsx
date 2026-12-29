"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { useI18n } from "./i18n-provider";

const MARKS = [
  { status: "replied", label: "report_mark_replied" },
  { status: "resolved", label: "report_mark_resolved" },
  { status: "unresolved", label: "report_mark_unresolved" },
] as const;

/**
 * The buttons with which the sender or the tenant rep marks a sent report. Nothing reads
 * the replies to a report: these marks are the only way the site learns of one.
 */
export function ReportStatusControl({ reportId, status }: { reportId: string; status: string }) {
  const router = useRouter();
  const { t } = useI18n();
  const [saving, setSaving] = useState(false);
  const marked = MARKS.some((mark) => mark.status === status);

  async function mark(next: string) {
    setSaving(true);
    try {
      const res = await fetch(`/api/reports/${reportId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: next }),
      });
      if (!res.ok) throw new Error("Failed to mark the report");
      toast.success(t("report_mark_saved"));
      router.refresh();
    } catch {
      toast.error(t("report_mark_failed"));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="mt-6 border-2 border-[var(--color-border)] bg-[var(--color-charcoal-light)] p-4">
      <p className="uppercase-label text-terracotta">{t("report_mark_title")}</p>
      <p className="mt-1 text-xs text-[var(--color-text-secondary)]">{t("report_mark_help")}</p>
      <div className="mt-4 flex flex-wrap items-center gap-3">
        {MARKS.map((item) => (
          <button
            key={item.status}
            type="button"
            onClick={() => mark(item.status)}
            disabled={saving || status === item.status}
            aria-pressed={status === item.status}
            className={`btn btn-sm ${status === item.status ? "btn-primary" : "btn-outline"}`}
          >
            {t(item.label)}
          </button>
        ))}
        {marked && (
          <button type="button" onClick={() => mark("sent")} disabled={saving} className="btn btn-sm btn-ghost">
            {t("report_mark_undo")}
          </button>
        )}
      </div>
    </div>
  );
}
