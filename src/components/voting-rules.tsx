import type { AppStrings } from "@/lib/get-app-strings";
import type { ActiveMode, Majority } from "@/lib/governance-limits";

/** The rules a vote is decided by, in the words of the building's mode. */
export function VotingRules({ mode, quorumPercent, majorityRule, t }: { mode: ActiveMode; quorumPercent: number; majorityRule: Majority; t: (key: keyof AppStrings) => string }) {
  const board = mode !== "association";
  return (
    <ul className="list-disc space-y-1 ps-5 text-sm text-offwhite">
      <li>{board ? t(`gov_rule_weight_${mode}`) : t("gov_rule_one_vote")}</li>
      <li>{(board ? t(`gov_rule_quorum_${mode}`) : t("gov_rule_quorum")).replace("{percent}", String(quorumPercent))}</li>
      <li>{(board ? t(`gov_rule_majority_${mode}`) : t("gov_rule_majority")).replace("{majority}", t(`audit_value_majority_${majorityRule}`))}</li>
    </ul>
  );
}
