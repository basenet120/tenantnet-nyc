"use client";

import { useState } from "react";
import { toast } from "sonner";
import { useAdminI18n } from "./admin-i18n-provider";
import { ToggleSwitch } from "./toggle-switch";

type Settings = {
  autoForwardPosts: boolean;
  autoForwardSections: string[];
  notifyDigest: boolean;
};

/** An admin's own email settings. Saved by PATCH /api/admin/notification-settings. */
export function AdminNotificationSettings({
  initial,
  sections,
}: {
  initial: Settings;
  sections: { id: string; name: string }[];
}) {
  const { t } = useAdminI18n();
  const [settings, setSettings] = useState(initial);
  const [saving, setSaving] = useState(false);

  function toggleSection(id: string) {
    setSettings((current) => ({
      ...current,
      autoForwardSections: current.autoForwardSections.includes(id)
        ? current.autoForwardSections.filter((sectionId) => sectionId !== id)
        : [...current.autoForwardSections, id],
    }));
  }

  async function save() {
    setSaving(true);
    try {
      const res = await fetch("/api/admin/notification-settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(settings),
      });
      if (res.ok) {
        toast.success(t("notif_saved"));
      } else {
        toast.error(t("notif_failed"));
      }
    } catch {
      toast.error(t("notif_failed"));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-4">
      <p className="text-sm text-[var(--color-text-secondary)]">{t("notif_intro")}</p>

      <ToggleSwitch
        label={t("notif_forward")}
        description={t("notif_forward_desc")}
        checked={settings.autoForwardPosts}
        onChange={(autoForwardPosts) => setSettings((current) => ({ ...current, autoForwardPosts }))}
      />

      {settings.autoForwardPosts && sections.length > 0 && (
        <div className="card-dark" role="group" aria-labelledby="notif-sections">
          <p id="notif-sections" className="section-label">{t("notif_sections")}</p>
          <p className="mb-3 text-xs text-[var(--color-text-secondary)]">{t("notif_sections_desc")}</p>
          <div className="flex flex-wrap gap-x-6 gap-y-2">
            {sections.map((section) => (
              <label key={section.id} className="cursor-pointer">
                {/* The site's stylesheet lays every label out as a block, so the row is a span. */}
                <span className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={settings.autoForwardSections.includes(section.id)}
                    onChange={() => toggleSection(section.id)}
                    className="accent-[var(--color-terracotta)]"
                  />
                  {section.name}
                </span>
              </label>
            ))}
          </div>
        </div>
      )}

      <ToggleSwitch
        label={t("notif_digest")}
        description={t("notif_digest_desc")}
        checked={settings.notifyDigest}
        onChange={(notifyDigest) => setSettings((current) => ({ ...current, notifyDigest }))}
      />

      <button onClick={save} disabled={saving} className="btn btn-primary disabled:opacity-50">
        {saving ? t("notif_saving") : t("notif_save")}
      </button>
    </div>
  );
}
