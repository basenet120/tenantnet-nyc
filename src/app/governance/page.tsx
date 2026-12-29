import Link from "next/link";
import { Folded, GovernanceFrame } from "@/components/governance-frame";
import { MeetingForm } from "@/components/meeting-forms";
import { MotionForm, RulesForm } from "@/components/motion-forms";
import { MotionList } from "@/components/motion-list";
import { VotingRules } from "@/components/voting-rules";
import { newYorkTime } from "@/lib/audit-log";
import { governanceOf, isBoard, readsAsTenantSide } from "@/lib/governance";
import { openGovernancePage } from "@/lib/governance-page";
import { keepsMeetings, listMeetings } from "@/lib/meetings";
import { listMotions } from "@/lib/motions";
import { can } from "@/lib/permissions";
import { titled } from "@/lib/page-title";

export const generateMetadata = titled("gov_crumb", governanceOf);

/**
 * A building's association or board: its meetings, its motions and the rules they are
 * decided by. Who is shown what is decided in src/lib/governance.ts; without a mode, or
 * for a viewer who is not told of it, the page does not exist.
 */
export default async function GovernancePage() {
  const { session, governance, t, lang, dir } = await openGovernancePage();
  const [meetings, motions] = await Promise.all([listMeetings(session), listMotions(session)]);
  const keeps = keepsMeetings(session);
  const board = isBoard(governance.mode);
  const tenantSide = readsAsTenantSide(session);
  const onBoard = board && can(session, "board");

  return (
    <GovernanceFrame title={t(`audit_value_mode_${governance.mode}`)} building={governance.buildingName} back={{ href: "/dashboard", label: t("nav_back_dashboard") }} dir={dir}>
      <div className="space-y-4">
        {tenantSide ? (
          <>
            <p className="text-sm text-offwhite">{board ? t("gov_board_intro") : t("gov_intro")}</p>
            <p className="text-xs text-[var(--color-text-secondary)]">{board ? t("gov_board_who_sees") : t("gov_who_sees")}</p>
            <div className="flex flex-wrap gap-3">
              <Link href="/governance/offices" className="btn btn-outline btn-sm no-underline">
                {t("gov_offices_title")}
              </Link>
              {board && (
                <Link href="/governance/finances" className="btn btn-outline btn-sm no-underline">
                  {t("gov_finances_title")}
                </Link>
              )}
              {isBoard(governance.mode) && onBoard && (
                <Link href="/governance/weights" className="btn btn-outline btn-sm no-underline">
                  {t(`gov_weights_title_${governance.mode}`)}
                </Link>
              )}
            </div>
          </>
        ) : (
          <p className="text-sm text-offwhite">{t("gov_board_management_intro")}</p>
        )}
      </div>

      <section className="space-y-4">
        <h2 className="section-label">{t("gov_motions_heading")}</h2>
        {motions.length === 0 ? <p className="text-sm text-[var(--color-text-secondary)]">{t("gov_motions_empty")}</p> : <MotionList motions={motions} t={t} />}
        {keeps && (
          <Folded label={t("gov_motion_new")}>
            <MotionForm board={board} meetings={meetings.filter((meeting) => !meeting.closed).map(({ id, title }) => ({ id, title }))} />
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
                  {(meeting.closed || meeting.published) && (
                    <span className="mt-2 flex flex-wrap gap-2">
                      {meeting.closed && <span className="badge badge-amber">{t("gov_closed_badge")}</span>}
                      {meeting.published && <span className="badge badge-sage">{t("gov_minutes_badge")}</span>}
                    </span>
                  )}
                </Link>
              </li>
            ))}
          </ul>
        )}
        {keeps && (
          <Folded label={t("gov_meeting_new")}>
            <MeetingForm audience={board ? "board" : "association"} />
          </Folded>
        )}
        {onBoard && (
          <Folded label={t("gov_closed_new")}>
            <MeetingForm audience="closed" />
          </Folded>
        )}
      </section>

      {tenantSide && (
        <section className="space-y-4">
          <h2 className="section-label">{t("gov_rules_heading")}</h2>
          <VotingRules mode={governance.mode} quorumPercent={governance.quorumPercent} majorityRule={governance.majorityRule} t={t} />
          {keeps && (
            <Folded label={t("gov_rules_change")}>
              <RulesForm board={board} quorumPercent={governance.quorumPercent} majorityRule={governance.majorityRule} />
            </Folded>
          )}
        </section>
      )}
    </GovernanceFrame>
  );
}
