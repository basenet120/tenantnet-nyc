import { notFound } from "next/navigation";
import { Folded, GovernanceFrame, WrittenText } from "@/components/governance-frame";
import { MeetingForm, MinutesForm, RemoveMeeting } from "@/components/meeting-forms";
import { MotionForm } from "@/components/motion-forms";
import { MotionList } from "@/components/motion-list";
import { newYorkTime } from "@/lib/audit-log";
import { isBoard } from "@/lib/governance";
import { openGovernancePage } from "@/lib/governance-page";
import { readMeeting } from "@/lib/meetings";
import { listMotions } from "@/lib/motions";
import { newYorkLocal } from "@/lib/new-york-time";
import { roleText } from "@/lib/role-wording";
import { titled } from "@/lib/page-title";

export const generateMetadata = titled("gov_crumb_meeting", (session, { id }) => readMeeting(session, id));

/** One meeting: when and where, its agenda, its motions and its published minutes with every correction. */
export default async function MeetingPage({ params }: { params: Promise<{ id: string }> }) {
  const { session, governance, t, lang, dir } = await openGovernancePage();
  const meeting = await readMeeting(session, (await params).id);
  if (!meeting) notFound();

  // No motion belongs to a closed session.
  const motions = meeting.closed ? [] : await listMotions(session, meeting.id);
  const keeps = meeting.draft !== null;
  const board = isBoard(governance.mode);
  const audience = meeting.closed ? "closed" : board ? "board" : "association";
  const published = meeting.minutes.length > 0;

  return (
    <GovernanceFrame title={meeting.title} building={governance.buildingName} back={{ href: "/governance", label: t("gov_back") }} dir={dir}>
      {meeting.closed && (
        <div className="card-dark space-y-3">
          <span className="badge badge-amber">{t("gov_closed_badge")}</span>
          <p className="text-sm text-offwhite">{t("gov_closed_note")}</p>
        </div>
      )}
      <dl className="space-y-2 text-sm">
        <div className="flex flex-wrap gap-x-3">
          <dt className="text-[var(--color-text-secondary)]">{t("gov_when")}</dt>
          <dd className="text-offwhite">
            <time dateTime={meeting.startsAt.toISOString()}>{newYorkTime(meeting.startsAt, lang)}</time>
          </dd>
        </div>
        {meeting.place && (
          <div className="flex flex-wrap gap-x-3">
            <dt className="text-[var(--color-text-secondary)]">{t("gov_place_label")}</dt>
            <dd className="text-offwhite break-words" dir="auto">
              {meeting.place}
            </dd>
          </div>
        )}
      </dl>

      <section className="space-y-4">
        <h2 className="section-label">{t("gov_agenda_label")}</h2>
        {meeting.agenda ? <WrittenText>{meeting.agenda}</WrittenText> : <p className="text-sm text-[var(--color-text-secondary)]">{t("gov_agenda_empty")}</p>}
      </section>

      {(motions.length > 0 || (keeps && !meeting.closed)) && (
        <section className="space-y-4">
          <h2 className="section-label">{t("gov_motions_heading")}</h2>
          {motions.length > 0 ? <MotionList motions={motions} t={t} /> : <p className="text-sm text-[var(--color-text-secondary)]">{t("gov_motions_empty")}</p>}
          {keeps && (
            <Folded label={t("gov_motion_new")}>
              <MotionForm board={board} meetings={[{ id: meeting.id, title: meeting.title }]} meetingId={meeting.id} />
            </Folded>
          )}
        </section>
      )}

      <section className="space-y-4">
        <h2 className="section-label">{t("gov_minutes_label")}</h2>
        {!published && <p className="text-sm text-[var(--color-text-secondary)]">{t("gov_minutes_empty")}</p>}
        {meeting.minutes.map((minutes, index) => (
          <article key={minutes.id} className="card-dark space-y-3">
            <p className="flex flex-wrap items-center gap-2 text-xs text-[var(--color-text-secondary)]">
              <span className={`badge ${index === 0 ? "badge-sage" : "badge-amber"}`}>{index === 0 ? t("gov_minutes_original") : t("gov_minutes_correction")}</span>
              <span>{roleText(minutes.publishedByRole, t)}</span>
              <time dateTime={minutes.createdAt.toISOString()}>{newYorkTime(minutes.createdAt, lang)}</time>
            </p>
            <WrittenText>{minutes.body}</WrittenText>
          </article>
        ))}
        {keeps && (
          <Folded label={published ? t("gov_correction_write") : t("gov_minutes_write")}>
            <MinutesForm key={meeting.minutes.length} id={meeting.id} audience={audience} draft={meeting.draft ?? ""} correction={published} />
          </Folded>
        )}
      </section>

      {keeps && !published && (
        <section className="space-y-4">
          <h2 className="section-label">{t("gov_meeting_change")}</h2>
          <Folded label={t("gov_change")}>
            <MeetingForm audience={audience} meeting={{ id: meeting.id, title: meeting.title, startsAt: newYorkLocal(meeting.startsAt), place: meeting.place, agenda: meeting.agenda }} />
          </Folded>
          <RemoveMeeting id={meeting.id} />
        </section>
      )}
    </GovernanceFrame>
  );
}
