import Link from "next/link";
import { notFound } from "next/navigation";
import { Folded, GovernanceFrame, WrittenText } from "@/components/governance-frame";
import { CloseMotion, DraftActions, MotionForm, VoteForm } from "@/components/motion-forms";
import { MotionState } from "@/components/motion-list";
import { newYorkTime } from "@/lib/audit-log";
import { VOTE_CHOICES } from "@/lib/governance-limits";
import { openGovernancePage } from "@/lib/governance-page";
import { keepsMeetings, listMeetings } from "@/lib/meetings";
import { readMotion } from "@/lib/motions";

/**
 * One motion: what it says, the rules it is decided by, the vote of the reader's unit, and
 * the result once it is closed. readMotion() decides what is told of the vote.
 */
export default async function MotionPage({ params }: { params: Promise<{ id: string }> }) {
  const { session, governance, t, lang, dir } = await openGovernancePage();
  const motion = await readMotion(session, (await params).id);
  if (!motion) notFound();

  const { vote, result, own } = motion;
  const keeps = keepsMeetings(session);
  const meetings = keeps && motion.status === "draft" ? await listMeetings(session) : [];

  return (
    <GovernanceFrame title={motion.title} building={governance.buildingName} back={{ href: "/governance", label: t("gov_back") }} dir={dir}>
      <div className="space-y-4">
        <p className="flex flex-wrap items-center gap-2">
          <MotionState motion={{ status: motion.status, outcome: motion.outcome }} t={t} />
          <span className="badge badge-muted">{motion.anonymous ? t("gov_anonymous") : t("gov_roll_call")}</span>
        </p>
        {motion.body && <WrittenText>{motion.body}</WrittenText>}
        {motion.meeting && (
          <p className="text-sm">
            <Link href={`/governance/meetings/${motion.meeting.id}`} dir="auto">
              {motion.meeting.title}
            </Link>
          </p>
        )}
      </div>

      {result && (
        <section className="space-y-4">
          <h2 className="section-label">{t("gov_result_heading")}</h2>
          <p className="text-sm text-offwhite">{t(`gov_outcome_${result.outcome}`)}</p>
          <dl className="grid grid-cols-3 gap-3 text-center">
            {VOTE_CHOICES.map((choice) => (
              <div key={choice} className="card-dark">
                <dt className="text-xs text-[var(--color-text-secondary)]">{t(`gov_choice_${choice}`)}</dt>
                <dd className="font-display text-2xl text-offwhite">{result[choice].units}</dd>
              </div>
            ))}
          </dl>
          <p className="text-xs text-[var(--color-text-secondary)]">
            {t("gov_closed_at")} <time dateTime={result.closedAt.toISOString()}>{newYorkTime(result.closedAt, lang)}</time>
          </p>
        </section>
      )}

      {motion.status === "open" && own && (
        <section className="space-y-4">
          <h2 className="section-label">{t("gov_your_vote")}</h2>
          {!own.listed ? (
            <p className="text-sm text-[var(--color-text-secondary)]">{t("gov_not_listed")}</p>
          ) : own.voted ? (
            <p className="text-sm text-offwhite">{own.choice ? t("gov_voted_as").replace("{choice}", t(`gov_choice_${own.choice}`)) : t("gov_voted")}</p>
          ) : (
            <VoteForm id={motion.id} anonymous={motion.anonymous} />
          )}
        </section>
      )}

      {vote && (
        <section className="space-y-4">
          <h2 className="section-label">{t("gov_vote_heading")}</h2>
          <ul className="list-disc space-y-1 ps-5 text-sm text-offwhite">
            <li>{t("gov_turnout").replace("{voted}", String(vote.voted)).replace("{units}", String(vote.eligible.units))}</li>
            <li>{t("gov_rule_quorum").replace("{percent}", String(vote.quorumPercent))}</li>
            <li>{t("gov_rule_majority").replace("{majority}", t(`audit_value_majority_${vote.majorityRule}`))}</li>
          </ul>
          <p className="text-xs text-[var(--color-text-secondary)]">
            {t("gov_opened_at")} <time dateTime={vote.openedAt.toISOString()}>{newYorkTime(vote.openedAt, lang)}</time>
          </p>
          {motion.status === "open" && <p className="text-xs text-[var(--color-text-secondary)]">{motion.anonymous ? t("gov_open_anonymous_note") : t("gov_open_roll_call_note")}</p>}
          {vote.roll && vote.roll.length > 0 && (
            <ul className="divide-y divide-[var(--color-border)] border-y border-[var(--color-border)]">
              {vote.roll.map((one) => (
                <li key={one.unit} className="flex items-baseline justify-between gap-4 py-2 text-sm">
                  <span className="font-semibold text-offwhite">{one.unit}</span>
                  <span className="text-[var(--color-text-secondary)]">{one.choice ? t(`gov_choice_${one.choice}`) : t("gov_has_voted")}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {keeps && motion.status === "draft" && (
        <section className="space-y-4">
          <h2 className="section-label">{t("gov_draft_heading")}</h2>
          <p className="text-xs text-[var(--color-text-secondary)]">{t("gov_draft_note")}</p>
          <Folded label={t("gov_change")}>
            <MotionForm motion={{ id: motion.id, title: motion.title, body: motion.body, anonymous: motion.anonymous, meetingId: motion.meeting?.id ?? null }} meetings={meetings.map(({ id, title }) => ({ id, title }))} />
          </Folded>
          <DraftActions
            id={motion.id}
            note={`${t("gov_rule_quorum").replace("{percent}", String(governance.quorumPercent))} ${t("gov_rule_majority").replace("{majority}", t(`audit_value_majority_${governance.majorityRule}`))}`}
          />
        </section>
      )}

      {keeps && motion.status === "open" && <CloseMotion id={motion.id} />}
    </GovernanceFrame>
  );
}
