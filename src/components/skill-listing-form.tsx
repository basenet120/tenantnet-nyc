"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { MUTUAL_AID_LIMITS, SKILLS, type Skill } from "@/lib/mutual-aid-limits";
import { useI18n } from "./i18n-provider";
import styles from "./mutual-aid.module.css";

/**
 * A unit's own entry in the skills directory: added, changed and removed here. `own` is
 * the entry as it stands, or null when the unit is not in the directory. What is saved is
 * decided again by PUT /api/skills, which takes the unit from the session.
 */
export function SkillListingForm({ own }: { own: { skills: Skill[]; note: string } | null }) {
  const { t } = useI18n();
  const router = useRouter();
  const [skills, setSkills] = useState<Skill[]>(own?.skills ?? []);
  const [note, setNote] = useState(own?.note ?? "");
  const [busy, setBusy] = useState(false);

  function toggle(skill: Skill) {
    setSkills((chosen) => (chosen.includes(skill) ? chosen.filter((one) => one !== skill) : [...chosen, skill]));
  }

  /** Sends one change to the unit's entry, and reads the directory again when it was made. */
  async function send(init: RequestInit, done: string): Promise<boolean> {
    setBusy(true);
    try {
      const response = await fetch("/api/skills", init);
      if (!response.ok) {
        const answer: { error?: unknown } = await response.json().catch(() => ({}));
        throw new Error(typeof answer.error === "string" ? answer.error : "");
      }
      toast.success(done);
      router.refresh();
      return true;
    } catch (error) {
      toast.error((error instanceof Error && error.message) || t("skills_error"));
      return false;
    } finally {
      setBusy(false);
    }
  }

  function save(event: FormEvent) {
    event.preventDefault();
    if (skills.length === 0) return void toast.error(t("skills_choose_required"));
    void send({ method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ skills, note }) }, t("skills_saved"));
  }

  async function remove() {
    if (!window.confirm(t("skills_remove_confirm"))) return;
    if (await send({ method: "DELETE" }, t("skills_removed"))) {
      setSkills([]);
      setNote("");
    }
  }

  return (
    <form onSubmit={save} className="card-dark space-y-5">
      {!own && <p className="text-sm text-offwhite">{t("skills_own_none")}</p>}

      <div role="group" aria-labelledby="skills-label">
        <p id="skills-label" className="section-label">{t("skills_choose_label")}</p>
        <div className="grid gap-x-6 gap-y-2 sm:grid-cols-2">
          {SKILLS.map((skill) => (
            <label key={skill} className="cursor-pointer">
              {/* The site's stylesheet lays every label out as a block, so the row is a span. */}
              <span className="flex items-center gap-2 text-sm text-offwhite">
                <input type="checkbox" checked={skills.includes(skill)} onChange={() => toggle(skill)} className="accent-[var(--color-sage)]" />
                {t(`skill_${skill}`)}
              </span>
            </label>
          ))}
        </div>
      </div>

      <div>
        <label htmlFor="skill-note" className="section-label block">
          {t("skills_note_label")} ({t("skills_optional")})
        </label>
        <textarea
          id="skill-note"
          value={note}
          onChange={(event) => setNote(event.target.value)}
          placeholder={t("skills_note_placeholder")}
          maxLength={MUTUAL_AID_LIMITS.skillNote}
          rows={2}
        />
      </div>

      {/* Who will read it, and what is not added to it: said where the entry is written. */}
      <div className="space-y-2 text-xs text-[var(--color-text-secondary)]">
        <p>{t("skills_who_sees")}</p>
        <p>{t("skills_own_help")}</p>
        <p>{t("skills_offer_note")}</p>
      </div>

      <div className="flex flex-wrap gap-3">
        <button type="submit" disabled={busy} className={`btn ${styles.button}`}>
          {busy ? t("skills_saving") : own ? t("skills_update") : t("skills_add")}
        </button>
        {own && (
          <button type="button" disabled={busy} onClick={remove} className="btn btn-outline">
            {t("skills_remove")}
          </button>
        )}
      </div>
    </form>
  );
}
