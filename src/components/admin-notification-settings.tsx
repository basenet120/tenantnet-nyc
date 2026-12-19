"use client";

import { useState } from "react";
import { toast } from "sonner";
import { useAdminI18n } from "./admin-i18n-provider";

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

      <Toggle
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

      <Toggle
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

// The switch tenants have on their own settings page, for the same kind of choice.
function Toggle({
  label,
  description,
  checked,
  onChange,
}: {
  label: string;
  description: string;
  checked: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <div
      className="flex items-center justify-between p-4 border-2"
      style={{ borderColor: "var(--color-border)", backgroundColor: "var(--color-charcoal-light)" }}
    >
      <div>
        <p className="text-sm font-bold" style={{ color: "var(--color-offwhite)" }}>{label}</p>
        <p className="text-xs mt-0.5" style={{ color: "var(--color-text-secondary)" }}>{description}</p>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        onClick={() => onChange(!checked)}
        className="relative w-12 h-6 transition-colors shrink-0 ms-4"
        style={{
          backgroundColor: checked ? "var(--color-terracotta)" : "var(--color-charcoal-lighter)",
          border: "2px solid",
          borderColor: checked ? "var(--color-terracotta)" : "var(--color-border)",
        }}
      >
        <span
          className="block w-4 h-4 transition-transform"
          style={{
            backgroundColor: "var(--color-offwhite)",
            transform: checked ? "translateX(22px)" : "translateX(2px)",
          }}
        />
      </button>
    </div>
  );
}
