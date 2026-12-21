import Link from "next/link";
import type { MotionLine } from "@/lib/motions";

const BADGE = { passed: "badge-sage", failed: "badge-danger", no_quorum: "badge-muted" } as const;
type Words = (key: "gov_status_draft" | "gov_status_open" | "gov_roll_call" | "gov_anonymous" | "audit_value_outcome_passed" | "audit_value_outcome_failed" | "audit_value_outcome_no_quorum") => string;

/** Where a motion stands: a draft, open, or what the vote decided. */
export function MotionState({ motion, t }: { motion: Pick<MotionLine, "status" | "outcome">; t: Words }) {
  if (motion.outcome) return <span className={`badge ${BADGE[motion.outcome]}`}>{t(`audit_value_outcome_${motion.outcome}`)}</span>;
  return <span className={`badge ${motion.status === "open" ? "badge-amber" : "badge-muted"}`}>{motion.status === "open" ? t("gov_status_open") : t("gov_status_draft")}</span>;
}

export function MotionList({ motions, t }: { motions: MotionLine[]; t: Words }) {
  return (
    <ul className="divide-y divide-[var(--color-border)] border-y border-[var(--color-border)]">
      {motions.map((motion) => (
        <li key={motion.id}>
          <Link href={`/governance/motions/${motion.id}`} className="block py-4 no-underline">
            <span className="block font-semibold text-offwhite break-words" dir="auto">
              {motion.title}
            </span>
            <span className="mt-2 flex flex-wrap items-center gap-2">
              <MotionState motion={motion} t={t} />
              <span className="text-xs text-[var(--color-text-secondary)]">{motion.anonymous ? t("gov_anonymous") : t("gov_roll_call")}</span>
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}
