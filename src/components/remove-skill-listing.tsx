"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { useI18n } from "./i18n-provider";

/**
 * Takes one unit's entry out of the skills directory. Shown to the tenant side's admins;
 * DELETE /api/admin/skills/[id] decides again who may, and records it.
 */
export function RemoveSkillListing({ id, unit }: { id: string; unit: string }) {
  const { t } = useI18n();
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  async function remove() {
    if (!window.confirm(t("skills_admin_remove_confirm"))) return;
    setBusy(true);
    try {
      const response = await fetch(`/api/admin/skills/${id}`, { method: "DELETE" });
      if (!response.ok) throw new Error();
      toast.success(t("skills_admin_removed"));
      router.refresh();
    } catch {
      toast.error(t("skills_error"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <button type="button" disabled={busy} onClick={remove} className="btn btn-outline btn-sm" aria-label={`${t("skills_admin_remove")}: ${t("common_unit")} ${unit}`}>
      {t("skills_admin_remove")}
    </button>
  );
}
