"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { toast } from "sonner";
import AdminNav from "@/components/admin-nav";
import { useAdminContext } from "@/lib/use-admin-context";
import { useAdminI18n } from "@/components/admin-i18n-provider";
import { useI18n } from "@/components/i18n-provider";

type Section = {
  id: string;
  name: string;
  slug: string;
  hasIssueTracking: boolean;
  tenantOnly: boolean;
  mutualAid: boolean;
};

function generateSlug(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export default function AdminSectionsPage() {
  const { access, buildingName } = useAdminContext();
  const { t } = useAdminI18n();
  // What tenant-only does not protect against is said in the words the tenants are shown.
  const { t: tApp } = useI18n();
  const [sections, setSections] = useState<Section[]>([]);
  const [loading, setLoading] = useState(true);
  const [newName, setNewName] = useState("");
  const [newIssueTracking, setNewIssueTracking] = useState(false);
  const [newTenantOnly, setNewTenantOnly] = useState(false);
  const [newMutualAid, setNewMutualAid] = useState(false);
  const [adding, setAdding] = useState(false);

  useEffect(() => {
    fetch("/api/sections")
      .then((res) => res.json())
      .then((data) => {
        setSections(data);
        setLoading(false);
      });
  }, []);

  async function toggleIssueTracking(section: Section) {
    const res = await fetch("/api/admin/sections", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id: section.id,
        hasIssueTracking: !section.hasIssueTracking,
      }),
    });

    if (res.ok) {
      setSections((prev) =>
        prev.map((s) =>
          s.id === section.id
            ? { ...s, hasIssueTracking: !s.hasIssueTracking }
            : s,
        ),
      );
      toast.success(
        (section.hasIssueTracking ? t("sections_tracking_disabled") : t("sections_tracking_enabled")).replace("{section}", () => section.name),
      );
    } else {
      toast.error(t("sections_tracking_failed"));
    }
  }

  async function toggleTenantOnly(section: Section) {
    const tenantOnly = !section.tenantOnly;
    const named = (text: string) => text.replace("{section}", () => section.name);
    if (!confirm(named(tenantOnly ? t("sections_tenant_only_confirm_on") : t("sections_tenant_only_confirm_off")))) return;

    const res = await fetch("/api/admin/sections", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: section.id, tenantOnly }),
    });

    if (res.ok) {
      setSections((prev) => prev.map((s) => (s.id === section.id ? { ...s, tenantOnly } : s)));
      toast.success(named(tenantOnly ? t("sections_tenant_only_enabled") : t("sections_tenant_only_disabled")));
    } else {
      // 409: the section holds posts written for tenants only, and stays tenant-only.
      toast.error(res.status === 409 ? t("sections_tenant_only_has_posts") : t("sections_tenant_only_failed"));
    }
  }

  async function toggleMutualAid(section: Section) {
    const mutualAid = !section.mutualAid;
    const named = (text: string) => text.replace("{section}", () => section.name);
    if (!confirm(named(mutualAid ? t("sections_mutual_aid_confirm_on") : t("sections_mutual_aid_confirm_off")))) return;

    const res = await fetch("/api/admin/sections", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: section.id, mutualAid }),
    });

    if (res.ok) {
      // The answer is the section as it is now: making one a mutual-aid section also made it tenant-only.
      const saved: Section = await res.json();
      setSections((prev) => prev.map((s) => (s.id === section.id ? { ...s, mutualAid: saved.mutualAid, tenantOnly: saved.tenantOnly } : s)));
      toast.success(named(mutualAid ? t("sections_mutual_aid_enabled") : t("sections_mutual_aid_disabled")));
    } else {
      // 409: the section tracks issues, or holds posts that have a status.
      toast.error(res.status === 409 ? t("sections_mutual_aid_conflict") : t("sections_mutual_aid_failed"));
    }
  }

  async function addSection(e: React.FormEvent) {
    e.preventDefault();
    if (!newName.trim()) return;

    setAdding(true);
    const slug = generateSlug(newName);

    const res = await fetch("/api/admin/sections", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: newName.trim(),
        slug,
        // A mutual-aid section never tracks issues and is always tenant-only.
        hasIssueTracking: newIssueTracking && !newMutualAid,
        tenantOnly: newTenantOnly || newMutualAid,
        mutualAid: newMutualAid,
      }),
    });

    if (res.ok) {
      const section = await res.json();
      setSections((prev) => [...prev, section]);
      setNewName("");
      setNewIssueTracking(false);
      setNewTenantOnly(false);
      setNewMutualAid(false);
      toast.success(t("sections_added").replace("{section}", () => section.name));
    } else {
      toast.error(t("sections_add_failed"));
    }
    setAdding(false);
  }

  return (
    <div className="container-wide py-8">
      {/* Header */}
      <div className="mb-6">
        <p className="section-label border-b-0 mb-1">{t("building_title")}</p>
        <h1 className="text-3xl tracking-tight">{t("sections_title")}</h1>
      </div>

      <AdminNav current="/admin/sections" access={access} buildingName={buildingName} />

      {/* What a tenant-only section is, and what it is not. */}
      <div className="mt-8 card-dark border-l-[3px] border-l-sage">
        <p className="text-sm text-offwhite">
          <span className="badge badge-sage me-2">{t("sections_tenant_only_label")}</span>
          {t("sections_tenant_only_help")}
        </p>
        <p className="mt-3 text-xs text-[var(--color-text-secondary)]">{tApp("tenant_only_discovery")}</p>
      </div>

      {/* What a mutual-aid section is, and where the list that goes with it is kept. */}
      <div className="mt-4 card-dark border-l-[3px] border-l-sage">
        <p className="text-sm text-offwhite">
          <span className="badge badge-sage me-2">{t("sections_mutual_aid_label")}</span>
          {t("sections_mutual_aid_help")}
        </p>
        <p className="mt-3 text-xs text-[var(--color-text-secondary)]">{t("sections_resources_help")}</p>
        <Link href="/mutual-aid/resources" className="btn btn-outline btn-sm mt-3 no-underline">
          {t("sections_resources_link")}
        </Link>
      </div>

      {/* Section List */}
      <div className="mt-8">
        {loading ? (
          <p role="status" className="text-sm text-[var(--color-text-secondary)]">{t("sections_loading")}</p>
        ) : sections.length === 0 ? (
          <p className="text-sm text-[var(--color-text-secondary)]">{t("sections_none")}</p>
        ) : (
          <ul className="divide-y divide-[var(--color-border)]">
            {sections.map((section) => (
              <li
                key={section.id}
                className="flex flex-wrap items-center justify-between gap-3 py-4"
              >
                <div>
                  <p className="text-sm font-semibold text-offwhite">
                    {section.name}
                    {section.tenantOnly && <span className="badge badge-sage ms-2">{t("sections_tenant_only_label")}</span>}
                    {section.mutualAid && <span className="badge badge-sage ms-2">{t("sections_mutual_aid_label")}</span>}
                  </p>
                  <p className="text-xs text-[var(--color-text-secondary)]">
                    /{section.slug}
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    onClick={() => toggleMutualAid(section)}
                    aria-label={`${section.mutualAid ? t("sections_mutual_aid_on") : t("sections_mutual_aid_off")}, ${section.name}`}
                    className={`btn btn-sm ${
                      section.mutualAid ? "btn-primary" : "btn-outline"
                    }`}
                  >
                    {section.mutualAid ? t("sections_mutual_aid_on") : t("sections_mutual_aid_off")}
                  </button>
                  {/* A mutual-aid section is always tenant-only and never tracks issues:
                      neither can be switched until mutual aid is off. */}
                  <button
                    onClick={() => toggleTenantOnly(section)}
                    aria-label={`${section.tenantOnly ? t("sections_tenant_only_on") : t("sections_tenant_only_off")}, ${section.name}`}
                    disabled={section.mutualAid}
                    title={section.mutualAid ? t("sections_mutual_aid_locked") : undefined}
                    className={`btn btn-sm ${
                      section.tenantOnly ? "btn-primary" : "btn-outline"
                    }`}
                  >
                    {section.tenantOnly ? t("sections_tenant_only_on") : t("sections_tenant_only_off")}
                  </button>
                  <button
                    onClick={() => toggleIssueTracking(section)}
                    aria-label={`${section.hasIssueTracking ? t("sections_tracking_on") : t("sections_tracking_off")}, ${section.name}`}
                    disabled={section.mutualAid}
                    title={section.mutualAid ? t("sections_mutual_aid_locked") : undefined}
                    className={`btn btn-sm ${
                      section.hasIssueTracking ? "btn-primary" : "btn-outline"
                    }`}
                  >
                    {section.hasIssueTracking ? t("sections_tracking_on") : t("sections_tracking_off")}
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* Add Section */}
      <div className="mt-10">
        <h2 className="section-label">{t("sections_add")}</h2>
        <form onSubmit={addSection} className="card-dark">
          <div className="flex flex-wrap items-end gap-4">
            <div className="flex-1 min-w-[200px]">
              <label htmlFor="section-name">{t("sections_name")}</label>
              <input
                id="section-name"
                type="text"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder={t("sections_placeholder")}
                required
              />
              {newName.trim() && (
                <p className="mt-1 text-xs text-[var(--color-text-secondary)]">
                  {t("sections_slug")} <span className="text-terracotta-light">{generateSlug(newName)}</span>
                </p>
              )}
            </div>
            <label className="flex items-center gap-2 text-sm text-[var(--color-text-secondary)] cursor-pointer pb-1">
              <input
                type="checkbox"
                checked={newIssueTracking && !newMutualAid}
                disabled={newMutualAid}
                onChange={(e) => setNewIssueTracking(e.target.checked)}
                className="accent-[var(--color-terracotta)]"
              />
              {t("sections_tracking_label")}
            </label>
            <label className="flex items-center gap-2 text-sm text-[var(--color-text-secondary)] cursor-pointer pb-1">
              <input
                type="checkbox"
                checked={newTenantOnly || newMutualAid}
                disabled={newMutualAid}
                onChange={(e) => setNewTenantOnly(e.target.checked)}
                className="accent-[var(--color-terracotta)]"
              />
              {t("sections_tenant_only_label")}
            </label>
            <label className="flex items-center gap-2 text-sm text-[var(--color-text-secondary)] cursor-pointer pb-1">
              <input
                type="checkbox"
                checked={newMutualAid}
                onChange={(e) => setNewMutualAid(e.target.checked)}
                className="accent-[var(--color-sage)]"
              />
              {t("sections_mutual_aid_label")}
            </label>
            <button
              type="submit"
              disabled={adding}
              className="btn btn-primary disabled:opacity-50"
            >
              {adding ? t("sections_adding") : t("sections_add")}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
