import Link from "next/link";
import { Folded, GovernanceFrame } from "@/components/governance-frame";
import { MeetingForm } from "@/components/meeting-forms";
import { MotionForm, RulesForm } from "@/components/motion-forms";
import { MotionList } from "@/components/motion-list";
import { newYorkTime } from "@/lib/audit-log";
import { openGovernancePage } from "@/lib/governance-page";
import { keepsMeetings, listMeetings } from "@/lib/meetings";
import { listMotions } from "@/lib/motions";

/**
 * A building's association or board: its meetings, its motions and the rules they are
 * decided by. Who is shown what is decided in src/lib/governance.ts; without a mode, or
 * for a viewer who is not told of it, the page does not exist.
 */
export default async function GovernancePage() {
  const { session, governance, t, lang, dir } = await openGovernancePage();
  const [meetings, motions] = await Promise.all([listMeetings(session), listMotions(session)]);
  const keeps = keepsMeetings(session);

  return (
    <GovernanceFrame title={t(`audit_value_mode_${governance.mode}`)} building={governance.buildingName} back={{ href: "/dashboard", label: t("nav_back_dashboard") }} dir={dir}>
      <div className="space-y-4">
        <p className="text-sm text-offwhite">{t("gov_intro")}</p>
        <p className="text-xs text-[var(--color-text-secondary)]">{t("gov_who_sees")}</p>
        <Link href="/governance/offices" className="btn btn-outline btn-sm no-underline">
          {t("gov_offices_title")}
        </Link>
      </div>

      <section className="space-y-4">
        <h2 className="section-label">{t("gov_motions_heading")}</h2>
        {motions.length === 0 ? <p className="text-sm text-[var(--color-text-secondary)]">{t("gov_motions_empty")}</p> : <MotionList motions={motions} t={t} />}
        {keeps && (
          <Folded label={t("gov_motion_new")}>
            <MotionForm meetings={meetings.map(({ id, title }) => ({ id, title }))} />
          </Folded>
        )}
      </section>

      <section className="space-y-4">
        <h2 className="section-label">{t("gov_meetings_heading")}</h2>
        {meetings.length === 0 ? (
          <p className="text-sm text-[var(--color-text-secondary)]">{t("gov_meetings_empty")}</p>
        ) : (
          <ul className="divide-y divide-[var(--color-border)] border-y border-[var(--color-border)]">
            {meetings.map((meeting) => (
              <li key={meeting.id}>
                <Link href={`/governance/meetings/${meeting.id}`} className="block py-4 no-underline">
                  <span className="block font-semibold text-offwhite break-words" dir="auto">
                    {meeting.title}
                  </span>
                  <span className="mt-1 block text-xs text-[var(--color-text-secondary)]">
                    <time dateTime={meeting.startsAt.toISOString()}>{newYorkTime(meeting.startsAt, lang)}</time>
                  </span>
                  {meeting.published && <span className="badge badge-sage mt-2">{t("gov_minutes_badge")}</span>}
                </Link>
              </li>
            ))}
          </ul>
        )}
        {keeps && (
          <Folded label={t("gov_meeting_new")}>
            <MeetingForm />
          </Folded>
        )}
      </section>

      <section className="space-y-4">
        <h2 className="section-label">{t("gov_rules_heading")}</h2>
        <ul className="list-disc space-y-1 ps-5 text-sm text-offwhite">
          <li>{t("gov_rule_one_vote")}</li>
          <li>{t("gov_rule_quorum").replace("{percent}", String(governance.quorumPercent))}</li>
          <li>{t("gov_rule_majority").replace("{majority}", t(`audit_value_majority_${governance.majorityRule}`))}</li>
        </ul>
        {keeps && (
          <Folded label={t("gov_rules_change")}>
            <RulesForm quorumPercent={governance.quorumPercent} majorityRule={governance.majorityRule} />
          </Folded>
        )}
      </section>
    </GovernanceFrame>
  );
}
