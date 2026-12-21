"use client";

import { useState, type FormEvent, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { GOVERNANCE_LIMITS, MAJORITY_RULES, QUORUM_PERCENT, VOTE_CHOICES, isOneOf, type Choice, type Majority } from "@/lib/governance-limits";
import { useI18n } from "./i18n-provider";
import { useSend } from "./use-send";

export type MotionFields = { title: string; body: string; anonymous: boolean; meetingId: string | null };

const MOTIONS = "/api/admin/governance/motions";

/** Writes the draft of a motion or, with `motion`, changes it. `meetings`: those it can belong to. `board`: one is governing. */
export function MotionForm({ motion, meetings, board, meetingId = null }: { board: boolean; motion?: { id: string } & MotionFields; meetings: { id: string; title: string }[]; meetingId?: string | null }) {
  const { t } = useI18n();
  const router = useRouter();
  const { busy, send } = useSend();
  const [title, setTitle] = useState(motion?.title ?? "");
  const [body, setBody] = useState(motion?.body ?? "");
  const [anonymous, setAnonymous] = useState(motion?.anonymous ?? false);
  const [meeting, setMeeting] = useState(motion ? motion.meetingId : meetingId);

  async function save(event: FormEvent) {
    event.preventDefault();
    const fields: MotionFields = { title, body, anonymous, meetingId: meeting };
    if (motion) {
      await send(`${MOTIONS}/${motion.id}`, "PUT", fields, t("gov_saved"));
      return;
    }
    const written = await send(MOTIONS, "POST", fields, t("gov_motion_saved"));
    if (written) router.push(`/governance/motions/${written.id}`);
  }

  return (
    <form onSubmit={save} className="space-y-4">
      <div>
        <label htmlFor="motion-title">{t("gov_title_label")}</label>
        <input id="motion-title" type="text" value={title} onChange={(event) => setTitle(event.target.value)} maxLength={GOVERNANCE_LIMITS.motionTitle} required dir="auto" />
      </div>
      <div>
        <label htmlFor="motion-body">{t("gov_motion_text_label")}</label>
        <textarea id="motion-body" value={body} onChange={(event) => setBody(event.target.value)} maxLength={GOVERNANCE_LIMITS.motionText} rows={6} dir="auto" />
      </div>
      <div>
        <label htmlFor="motion-meeting">{t("gov_motion_meeting_label")}</label>
        <select id="motion-meeting" value={meeting ?? ""} onChange={(event) => setMeeting(event.target.value || null)}>
          <option value="">{t("gov_motion_no_meeting")}</option>
          {meetings.map((one) => (
            <option key={one.id} value={one.id}>
              {one.title}
            </option>
          ))}
        </select>
      </div>
      <fieldset className="space-y-3">
        <legend className="uppercase-label mb-2 text-[var(--color-text-secondary)]">{t("gov_type_label")}</legend>
        <RadioRow name="motion-type" checked={!anonymous} onChange={() => setAnonymous(false)} label={t("gov_roll_call")} note={t("gov_roll_call_desc")} />
        <RadioRow name="motion-type" checked={anonymous} onChange={() => setAnonymous(true)} label={t("gov_anonymous")} note={board ? `${t("gov_anonymous_desc")} ${t("gov_board_anonymous_note")}` : t("gov_anonymous_desc")} />
      </fieldset>
      {board && <p className="text-xs text-[var(--color-text-secondary)]">{t("gov_board_motion_note")}</p>}
      <button type="submit" disabled={busy} className="btn btn-primary">
        {t("gov_save_draft")}
      </button>
    </form>
  );
}

function RadioRow({ name, checked, onChange, label, note }: { name: string; checked: boolean; onChange: () => void; label: string; note?: string }) {
  return (
    <label className="cursor-pointer">
      {/* The site's stylesheet lays every label out as a block, so the row is a span. */}
      <span className="flex items-start gap-3">
        <input type="radio" name={name} checked={checked} onChange={onChange} required className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--color-terracotta)]" />
        <span className="min-w-0">
          <span className="block text-sm font-semibold text-offwhite">{label}</span>
          {note && <span className="block text-xs text-[var(--color-text-secondary)]">{note}</span>}
        </span>
      </span>
    </label>
  );
}

/** Opens a draft for voting, or removes it. `children`: the rules it would be opened under. */
export function DraftActions({ id, board, children }: { id: string; board: boolean; children: ReactNode }) {
  const { t } = useI18n();
  const router = useRouter();
  const { busy, send } = useSend();

  async function remove() {
    if (!window.confirm(t("gov_motion_remove_confirm"))) return;
    if (await send(`${MOTIONS}/${id}`, "DELETE", undefined, t("gov_removed"))) router.push("/governance");
  }

  return (
    <div className="card-dark space-y-4">
      <p className="text-sm text-offwhite">{board ? t("gov_board_motion_open_note") : t("gov_motion_open_note")}</p>
      {children}
      <div className="flex flex-wrap gap-3">
        <button type="button" disabled={busy} onClick={() => window.confirm(t("gov_motion_open_confirm")) && void send(`${MOTIONS}/${id}/open`, "POST", undefined, t("gov_motion_opened"))} className="btn btn-primary">
          {t("gov_motion_open")}
        </button>
        <button type="button" disabled={busy} onClick={remove} className="btn btn-outline">
          {t("gov_motion_remove")}
        </button>
      </div>
    </div>
  );
}

/** Closes an open motion, for good. */
export function CloseMotion({ id }: { id: string }) {
  const { t } = useI18n();
  const { busy, send } = useSend();
  return (
    <div className="card-dark space-y-4">
      <p className="text-sm text-offwhite">{t("gov_motion_close_note")}</p>
      <button type="button" disabled={busy} onClick={() => window.confirm(t("gov_motion_close_confirm")) && void send(`${MOTIONS}/${id}/close`, "POST", undefined, t("gov_motion_closed"))} className="btn btn-primary">
        {t("gov_motion_close")}
      </button>
    </div>
  );
}

/** Votes for the reader's unit. What the building will see of it is said before the choice; `note`: more of it. */
export function VoteForm({ id, anonymous, note }: { id: string; anonymous: boolean; note?: string }) {
  const { t } = useI18n();
  const { busy, send } = useSend();
  const [choice, setChoice] = useState<Choice | null>(null);

  async function vote(event: FormEvent) {
    event.preventDefault();
    if (!choice || !window.confirm(t("gov_vote_confirm").replace("{choice}", t(`gov_choice_${choice}`)))) return;
    await send(`/api/governance/motions/${id}/vote`, "POST", { choice }, t("gov_vote_done"));
    setChoice(null);
  }

  return (
    <form onSubmit={vote} className="card-dark space-y-4">
      <p className="text-sm text-offwhite">{anonymous ? t("gov_vote_anonymous_note") : t("gov_vote_roll_call_note")}</p>
      {note && <p className="text-sm text-offwhite">{note}</p>}
      <fieldset className="space-y-3">
        <legend className="uppercase-label mb-2 text-[var(--color-text-secondary)]">{t("gov_vote_legend")}</legend>
        {VOTE_CHOICES.map((one) => (
          <RadioRow key={one} name="vote" checked={choice === one} onChange={() => setChoice(one)} label={t(`gov_choice_${one}`)} note={one === "abstain" ? t("gov_choice_abstain_desc") : undefined} />
        ))}
      </fieldset>
      <button type="submit" disabled={busy || !choice} className="btn btn-primary">
        {t("gov_vote_cast")}
      </button>
    </form>
  );
}

/** The building's voting rules, for whoever may change them. */
export function RulesForm({ quorumPercent, majorityRule, board }: { board: boolean; quorumPercent: number; majorityRule: Majority }) {
  const { t } = useI18n();
  const { busy, send } = useSend();
  const [quorum, setQuorum] = useState(String(quorumPercent));
  const [majority, setMajority] = useState<Majority>(majorityRule);

  function save(event: FormEvent) {
    event.preventDefault();
    void send("/api/admin/governance/rules", "PUT", { quorumPercent: Number(quorum), majorityRule: majority }, t("gov_saved"));
  }

  return (
    <form onSubmit={save} className="space-y-4">
      <div>
        <label htmlFor="rules-quorum">{board ? t("gov_quorum_label_board") : t("gov_quorum_label")}</label>
        <input id="rules-quorum" type="number" inputMode="numeric" min={QUORUM_PERCENT.min} max={QUORUM_PERCENT.max} step={1} value={quorum} onChange={(event) => setQuorum(event.target.value)} required />
      </div>
      <div>
        <label htmlFor="rules-majority">{t("gov_majority_label")}</label>
        <select id="rules-majority" value={majority} onChange={(event) => isOneOf(MAJORITY_RULES, event.target.value) && setMajority(event.target.value)}>
          {MAJORITY_RULES.map((rule) => (
            <option key={rule} value={rule}>
              {t(`audit_value_majority_${rule}`)}
            </option>
          ))}
        </select>
      </div>
      <p className="text-xs text-[var(--color-text-secondary)]">{t("gov_rules_form_note")}</p>
      <button type="submit" disabled={busy} className="btn btn-primary">
        {t("gov_save")}
      </button>
    </form>
  );
}
