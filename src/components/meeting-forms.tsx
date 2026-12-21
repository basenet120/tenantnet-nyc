"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { GOVERNANCE_LIMITS } from "@/lib/governance-limits";
import { useI18n } from "./i18n-provider";
import { useSend } from "./use-send";

/** The look of the site's inputs, for the two kinds globals.css does not name. */
export const DATE_INPUT =
  "w-full rounded-[calc(var(--radius)*0.75)] border-[length:var(--border-width)] border-[var(--color-control)] bg-[var(--color-charcoal-light)] px-3.5 py-2.5 text-[0.9375rem] text-offwhite [color-scheme:dark]";

export type MeetingFields = { title: string; startsAt: string; place: string; agenda: string };

/** Who will read what is written: an association, a board's building with its management, or a board alone. */
export type Audience = "association" | "board" | "closed";
const MEETING_NOTE = { association: "gov_meeting_form_note", board: "gov_board_meeting_form_note", closed: "gov_closed_form_note" } as const;
const MINUTES_NOTE = { association: "gov_minutes_form_note", board: "gov_board_minutes_note", closed: "gov_closed_minutes_note" } as const;

/** Calls a meeting (a closed session, for the audience "closed") or, with `meeting`, changes one. */
export function MeetingForm({ audience, meeting }: { audience: Audience; meeting?: { id: string } & MeetingFields }) {
  const { t } = useI18n();
  const router = useRouter();
  const { busy, send } = useSend();
  const [fields, setFields] = useState<MeetingFields>(meeting ? { title: meeting.title, startsAt: meeting.startsAt, place: meeting.place, agenda: meeting.agenda } : { title: "", startsAt: "", place: "", agenda: "" });
  const set = (field: keyof MeetingFields) => (event: { target: { value: string } }) => setFields((now) => ({ ...now, [field]: event.target.value }));

  async function save(event: FormEvent) {
    event.preventDefault();
    const path = "/api/admin/governance/meetings";
    if (meeting) {
      await send(`${path}/${meeting.id}`, "PUT", fields, t("gov_saved"));
      return;
    }
    const called = await send(path, "POST", { ...fields, closed: audience === "closed" }, t("gov_meeting_called"));
    if (called) router.push(`/governance/meetings/${called.id}`);
  }

  return (
    <form onSubmit={save} className="space-y-4">
      <div>
        <label htmlFor={`${audience}-meeting-title`}>{t("gov_title_label")}</label>
        <input id={`${audience}-meeting-title`} type="text" value={fields.title} onChange={set("title")} maxLength={GOVERNANCE_LIMITS.meetingTitle} required dir="auto" />
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor={`${audience}-meeting-starts`}>{t("gov_starts_label")}</label>
          <input id={`${audience}-meeting-starts`} type="datetime-local" value={fields.startsAt} onChange={set("startsAt")} required className={DATE_INPUT} />
        </div>
        <div>
          <label htmlFor={`${audience}-meeting-place`}>{t("gov_place_label")}</label>
          <input id={`${audience}-meeting-place`} type="text" value={fields.place} onChange={set("place")} maxLength={GOVERNANCE_LIMITS.meetingPlace} dir="auto" />
        </div>
      </div>
      <div>
        <label htmlFor={`${audience}-meeting-agenda`}>{t("gov_agenda_label")}</label>
        <textarea id={`${audience}-meeting-agenda`} value={fields.agenda} onChange={set("agenda")} maxLength={GOVERNANCE_LIMITS.agenda} rows={6} dir="auto" />
      </div>
      <p className="text-xs text-[var(--color-text-secondary)]">{t(MEETING_NOTE[audience])}</p>
      <button type="submit" disabled={busy} className="btn btn-primary">
        {meeting ? t("gov_save") : audience === "closed" ? t("gov_closed_new") : t("gov_meeting_call")}
      </button>
    </form>
  );
}

/** Calls a meeting off. */
export function RemoveMeeting({ id }: { id: string }) {
  const { t } = useI18n();
  const router = useRouter();
  const { busy, send } = useSend();

  async function remove() {
    if (!window.confirm(t("gov_meeting_remove_confirm"))) return;
    if (await send(`/api/admin/governance/meetings/${id}`, "DELETE", undefined, t("gov_removed"))) router.push("/governance");
  }

  return (
    <button type="button" disabled={busy} onClick={remove} className="btn btn-outline btn-sm">
      {t("gov_meeting_remove")}
    </button>
  );
}

/** Writes minutes, or a correction to published ones: saved as a draft, then published for good. */
export function MinutesForm({ id, audience, draft, correction }: { id: string; audience: Audience; draft: string; correction: boolean }) {
  const { t } = useI18n();
  const { busy, send } = useSend();
  const [body, setBody] = useState(draft);
  const path = `/api/admin/governance/meetings/${id}/minutes`;

  async function publish(event: FormEvent) {
    event.preventDefault();
    if (!window.confirm(t("gov_minutes_publish_confirm"))) return;
    if (await send(path, "POST", { body, correction }, t("gov_minutes_published"))) setBody("");
  }

  return (
    <form onSubmit={publish} className="space-y-4">
      <div>
        <label htmlFor="minutes-body">{correction ? t("gov_correction_label") : t("gov_minutes_label")}</label>
        <textarea id="minutes-body" value={body} onChange={(event) => setBody(event.target.value)} maxLength={GOVERNANCE_LIMITS.minutes} rows={10} required dir="auto" />
      </div>
      <p className="text-xs text-[var(--color-text-secondary)]">{t(MINUTES_NOTE[audience])}</p>
      <div className="flex flex-wrap gap-3">
        <button type="submit" disabled={busy || !body.trim()} className="btn btn-primary">
          {correction ? t("gov_correction_publish") : t("gov_minutes_publish")}
        </button>
        <button type="button" disabled={busy} onClick={() => send(path, "PUT", { body }, t("gov_saved"))} className="btn btn-outline">
          {t("gov_save_draft")}
        </button>
      </div>
    </form>
  );
}
