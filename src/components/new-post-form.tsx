"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import Link from "next/link";
import { ImageUpload } from "@/components/image-upload";
import { useI18n } from "@/components/i18n-provider";
import styles from "@/components/mutual-aid.module.css";
import { TenantOnlyNotice } from "@/components/tenant-only-notice";
import { IMAGE_LIMITS } from "@/lib/constants";

// The levels a post can have (posts.visibility). Which of them this caller may use is
// decided on the server: postLevelsFor() in src/lib/post-input.ts.
type Level = "building" | "admin_only" | "units" | "draft";

type Draft = { id: string; title: string; content: string; sectionId: string; imageUrls: string[] };

type Props = {
  sections: { id: string; name: string; tenantOnly: boolean; mutualAid: boolean }[];
  /** The other units of the building, for a post to chosen units. Empty for an admin. */
  units: { id: string; label: string }[];
  levels: Level[];
  /** The draft being changed, or null for a new post. */
  draft: Draft | null;
  initialSectionId: string;
  isAdmin: boolean;
};

function getLangFromCookie(): string {
  return document.cookie.match(/tn_lang=([a-z]{2})/)?.[1] ?? "en";
}

/** The form a post is written in. A draft is saved from it, opened in it again, and posted from it. */
export function NewPostForm({ sections, units, levels, draft, initialSectionId, isAdmin }: Props) {
  const router = useRouter();
  const { t } = useI18n();

  const [sectionId, setSectionId] = useState(initialSectionId);
  const [title, setTitle] = useState(draft?.title ?? "");
  const [content, setContent] = useState(draft?.content ?? "");
  const [keptImages, setKeptImages] = useState(draft?.imageUrls ?? []);
  const [newImages, setNewImages] = useState<string[]>([]);
  // A draft that is opened again stays a draft until its author chooses who it is for:
  // saving a correction must not post it to the building.
  const [visibility, setVisibility] = useState<Level>(draft ? "draft" : "building");
  const [chosenUnits, setChosenUnits] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  // Whether management reads the post depends on the section it goes into as well.
  const chosenSection = sections.find((section) => section.id === sectionId);
  const tenantOnly = chosenSection?.tenantOnly ?? false;
  const mutualAid = chosenSection?.mutualAid ?? false;

  const description: Record<Level, string> = {
    building: tenantOnly ? t("level_building_desc_tenant_only") : t("level_building_desc"),
    admin_only: isAdmin ? t("level_admin_only_desc_admin") : t("level_admin_only_desc"),
    units: t("level_units_desc"),
    draft: t("level_draft_desc"),
  };

  function toggleUnit(id: string) {
    setChosenUnits((chosen) => (chosen.includes(id) ? chosen.filter((unitId) => unitId !== id) : [...chosen, id]));
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError("");

    if (!sectionId || !title.trim() || !content.trim()) {
      setError(t("new_post_required"));
      return;
    }
    if (visibility === "units" && chosenUnits.length === 0) {
      setError(t("new_post_units_required"));
      return;
    }

    setSubmitting(true);

    try {
      // A draft is saved again, or posted, under its own address; anything else is a new post.
      const res = await fetch(draft ? `/api/posts/${draft.id}` : "/api/posts", {
        method: draft ? "PUT" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: title.trim(),
          sectionId,
          content: content.trim(),
          imageUrls: [...keptImages, ...newImages],
          visibility,
          // Sent with this level only: the server refuses units named on any other.
          ...(visibility === "units" && { recipientUnitIds: chosenUnits }),
          language: getLangFromCookie(),
        }),
      });

      if (!res.ok) {
        const data = await res.json().catch(() => null);
        throw new Error(data?.error || t("new_post_failed"));
      }

      const data = await res.json();
      if (visibility === "draft") toast.success(t("new_post_draft_saved"));
      router.push(`/post/${data.id}`);
      // The post page may be in the router's cache as it was before this change.
      router.refresh();
    } catch (err) {
      const message = err instanceof Error ? err.message : t("new_post_failed");
      setError(message);
      toast.error(message);
      setSubmitting(false);
    }
  }

  const savingDraft = visibility === "draft";

  return (
    <div className="min-h-dvh">
      {/* Header */}
      <header className="border-b-2 border-[var(--color-border)] px-5 sm:px-6 py-5">
        <div className="container-narrow flex items-center gap-4">
          <Link
            href="/dashboard"
            className="text-[var(--color-text-secondary)] hover:text-offwhite transition-colors"
            aria-label={t("nav_back_dashboard")}
          >
            <svg
              xmlns="http://www.w3.org/2000/svg"
              className="h-5 w-5 rtl:-scale-x-100"
              viewBox="0 0 20 20"
              fill="currentColor"
              aria-hidden="true"
            >
              <path
                fillRule="evenodd"
                d="M9.707 16.707a1 1 0 01-1.414 0l-6-6a1 1 0 010-1.414l6-6a1 1 0 011.414 1.414L5.414 9H17a1 1 0 110 2H5.414l4.293 4.293a1 1 0 010 1.414z"
                clipRule="evenodd"
              />
            </svg>
          </Link>
          <h1 className="font-display text-xl uppercase tracking-tight text-offwhite flex-1">
            {draft ? t("new_post_edit_title") : t("new_post_title")}
          </h1>
        </div>
      </header>

      <div className="container-narrow py-8">
        {error && (
          <div role="alert" className="mb-6 border-2 border-[var(--color-danger)] bg-[var(--color-danger)]/10 px-4 py-3 text-sm text-[var(--color-danger-text)]">
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-6">
          <div>
            <label htmlFor="section" className="section-label block">
              {t("new_post_section_label")}
            </label>
            <select
              id="section"
              value={sectionId}
              onChange={(e) => setSectionId(e.target.value)}
              required
            >
              <option value="">{t("new_post_section_placeholder")}</option>
              {sections.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.tenantOnly ? `${s.name} (${t("tenant_only_badge")})` : s.name}
                </option>
              ))}
            </select>
            {/* No status will be put on the post: said before it is written. */}
            {mutualAid && (
              <p className={`${styles.band} mt-3 text-sm text-offwhite`}>
                <span className="badge badge-sage me-2">{t("mutual_aid_badge")}</span>
                {t("mutual_aid_form_note")}
              </p>
            )}
            {tenantOnly && (
              <TenantOnlyNotice className="mt-3" badge={t("tenant_only_badge")} notice={t("tenant_only_notice")} discovery={t("tenant_only_discovery")} />
            )}
          </div>

          <div>
            <label htmlFor="title" className="section-label block">
              {t("new_post_title_label")}
            </label>
            <input
              id="title"
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={t("new_post_title_placeholder")}
              required
            />
          </div>

          <div>
            <label htmlFor="body" className="section-label block">
              {t("new_post_details_label")}
            </label>
            <textarea
              id="body"
              value={content}
              onChange={(e) => setContent(e.target.value)}
              placeholder={t("new_post_details_placeholder")}
              rows={6}
              required
            />
          </div>

          <div role="radiogroup" aria-labelledby="visibility-label">
            <p id="visibility-label" className="section-label">{t("new_post_visibility")}</p>
            <div className="space-y-3">
              {levels.map((level) => (
                <label key={level} className="cursor-pointer">
                  {/* The site's stylesheet lays every label out as a block, so the row is a span. */}
                  <span className="flex items-start gap-3">
                    <input
                      type="radio"
                      name="visibility"
                      value={level}
                      checked={visibility === level}
                      onChange={() => setVisibility(level)}
                      className="accent-[var(--color-terracotta)] mt-1"
                    />
                    <span>
                      <span className="block text-sm font-semibold text-offwhite">{t(`level_${level}`)}</span>
                      <span className="block text-xs text-[var(--color-text-secondary)]">{description[level]}</span>
                    </span>
                  </span>
                </label>
              ))}
            </div>
            <p className="mt-3 text-xs text-[var(--color-text-secondary)]">
              {t("level_system_admin_note")} {t("level_fixed_note")}
            </p>
          </div>

          {visibility === "units" && (
            <div className="card-dark" role="group" aria-labelledby="units-label">
              <p id="units-label" className="section-label">{t("new_post_units_label")}</p>
              <div className="flex flex-wrap gap-x-6 gap-y-2">
                {units.map((unit) => (
                  <label key={unit.id} className="cursor-pointer">
                    <span className="flex items-center gap-2 text-sm text-offwhite">
                      <input
                        type="checkbox"
                        checked={chosenUnits.includes(unit.id)}
                        onChange={() => toggleUnit(unit.id)}
                        className="accent-[var(--color-terracotta)]"
                      />
                      {t("common_unit")} {unit.label}
                    </span>
                  </label>
                ))}
              </div>
              <p className="mt-3 text-xs text-[var(--color-text-secondary)]">{t("new_post_units_note")}</p>
            </div>
          )}

          <div>
            <p className="section-label">{t("new_post_photos")}</p>
            {keptImages.length > 0 && (
              <div className="mb-3 flex flex-wrap gap-3">
                {keptImages.map((url, index) => (
                  <div key={url} className="relative">
                    {/* eslint-disable-next-line @next/next/no-img-element -- next/image would pass tenants' photos through Vercel's image optimizer: billed usage, and another place the photos go. */}
                    <img src={url} alt={t("upload_photo").replace("{number}", String(index + 1))} className="h-24 w-24 border-2 border-border object-cover" />
                    <button
                      type="button"
                      onClick={() => setKeptImages((kept) => kept.filter((keptUrl) => keptUrl !== url))}
                      aria-label={t("upload_remove").replace("{number}", String(index + 1))}
                      className="absolute -top-2 -end-2 flex h-6 w-6 items-center justify-center bg-danger text-[0.625rem] font-bold text-offwhite hover:bg-[#a33535] transition-colors"
                    >
                      x
                    </button>
                  </div>
                ))}
              </div>
            )}
            {keptImages.length < IMAGE_LIMITS.maxPerPost && (
              <ImageUpload
                maxImages={IMAGE_LIMITS.maxPerPost - keptImages.length}
                onImagesChange={setNewImages}
              />
            )}
          </div>

          <button
            type="submit"
            disabled={submitting}
            className={`btn w-full disabled:opacity-40 disabled:cursor-not-allowed ${mutualAid ? styles.button : "btn-primary"}`}
          >
            {savingDraft
              ? submitting ? t("new_post_saving") : t("new_post_save_draft")
              : submitting ? t("new_post_posting") : t("new_post_create")}
          </button>
        </form>
      </div>
    </div>
  );
}
