"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { GOVERNANCE_MODES, isOneOf, type ActiveMode } from "@/lib/governance-limits";
import { useAdminI18n } from "./admin-i18n-provider";

type Mode = ActiveMode | "none";

/** Chooses how a building governs itself. Only a system admin is shown it, and the route asks again. */
export function GovernanceModeForm({ buildingId, mode }: { buildingId: string; mode: Mode }) {
  const { t } = useAdminI18n();
  const router = useRouter();
  const [chosen, setChosen] = useState<Mode>(mode);
  const [busy, setBusy] = useState(false);

  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      const response = await fetch(`/api/admin/system/buildings/${buildingId}/mode`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ mode: chosen }) });
      const answer: { error?: unknown } = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(typeof answer.error === "string" ? answer.error : "");
      toast.success(t("gov_mode_saved"));
      router.refresh();
    } catch (error) {
      toast.error((error instanceof Error && error.message) || t("gov_mode_error"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={save} className="card-dark space-y-4">
      <div>
        <label htmlFor="governance-mode">{t("gov_mode_label")}</label>
        <select id="governance-mode" value={chosen} onChange={(event) => (event.target.value === "none" || isOneOf(GOVERNANCE_MODES, event.target.value)) && setChosen(event.target.value as Mode)}>
          {(["none", ...GOVERNANCE_MODES] as const).map((one) => (
            <option key={one} value={one}>
              {t(`gov_mode_${one}`)}
            </option>
          ))}
        </select>
      </div>
      <p className="text-xs text-[var(--color-text-secondary)]">{t("gov_mode_note")}</p>
      <button type="submit" disabled={busy || chosen === mode} className="btn btn-primary btn-sm">
        {t("gov_mode_save")}
      </button>
    </form>
  );
}
