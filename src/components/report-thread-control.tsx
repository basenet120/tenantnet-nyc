"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { useI18n } from "./i18n-provider";

const NONE = "";
const NEW = "new";

/**
 * Where a report sits in the building's inbox: one of the threads, a new one, or none. For
 * the tenant rep; the route behind it refuses everyone else.
 */
export function ReportThreadControl({
  reportId,
  subject,
  threadId,
  threads,
}: {
  reportId: string;
  /** The report's subject: a list has one of these controls for every report. */
  subject: string;
  threadId: string | null;
  threads: { id: string; title: string }[];
}) {
  const router = useRouter();
  const { t } = useI18n();
  const [naming, setNaming] = useState(false);
  const [title, setTitle] = useState("");
  const [saving, setSaving] = useState(false);

  async function save(target: { title: string } | { threadId: string | null }) {
    setSaving(true);
    try {
      const res = await fetch(`/api/admin/reports/${reportId}/thread`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(target),
      });
      if (!res.ok) throw new Error("Failed to update the thread");
      toast.success(t("reports_thread_saved"));
      setNaming(false);
      setTitle("");
      router.refresh();
    } catch {
      toast.error(t("reports_thread_failed"));
    } finally {
      setSaving(false);
    }
  }

  function choose(value: string) {
    if (value === NEW) return setNaming(true);
    setNaming(false);
    if (value !== (threadId ?? NONE)) save({ threadId: value === NONE ? null : value });
  }

  return (
    <div className="mt-3 flex flex-wrap items-center gap-2">
      <label className="flex items-center gap-2 text-xs text-[var(--color-text-secondary)]">
        <span className="uppercase tracking-wider">{t("reports_thread_label")}</span>
        <select
          aria-label={`${t("reports_thread_label")}: ${subject}`}
          value={naming ? NEW : (threadId ?? NONE)}
          onChange={(event) => choose(event.target.value)}
          disabled={saving}
          // The site's form styles are not in a layer, so a utility class cannot make this smaller.
          style={{ width: "auto", fontSize: "0.75rem", paddingBlock: "0.375rem" }}
        >
          <option value={NONE}>{t("reports_thread_none")}</option>
          {threads.map((thread) => (
            <option key={thread.id} value={thread.id}>
              {thread.title}
            </option>
          ))}
          <option value={NEW}>{t("reports_thread_new")}</option>
        </select>
      </label>
      {naming && (
        <>
          <input
            type="text"
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            maxLength={200}
            placeholder={t("reports_thread_name")}
            aria-label={t("reports_thread_name")}
            style={{ width: "14rem", fontSize: "0.75rem", paddingBlock: "0.375rem" }}
          />
          <button type="button" onClick={() => save({ title: title.trim() })} disabled={saving || !title.trim()} className="btn btn-sm btn-primary">
            {t("reports_thread_save")}
          </button>
        </>
      )}
    </div>
  );
}
