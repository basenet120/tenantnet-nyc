import type { AppStrings } from "@/lib/get-app-strings";
import type { ActiveMode, BoardMode } from "@/lib/governance-limits";
import type { Weight } from "@/lib/votes";
import { weightText } from "@/lib/weights";

type Words = (key: keyof AppStrings) => string;

/** A weight as the building's mode reads it: "250 shares", "2.5312%". */
export const inWords = (mode: ActiveMode, number: string, t: Words): string => t(mode === "condo" ? "gov_weight_percent" : "gov_weight_shares").replace("{number}", number);

/** The weight entered next to the weight that could vote now, and the units left out. */
export function WeightTotals({ mode, entered, voting, unweighed, t }: { mode: BoardMode; entered: Weight; voting: Weight; unweighed: string[]; t: Words }) {
  return (
    <div className="space-y-2 text-sm text-offwhite">
      <p>{t("gov_weights_entered").replace("{weight}", inWords(mode, weightText(entered), t))}</p>
      <p>{t("gov_weights_voting").replace("{weight}", inWords(mode, weightText(voting), t))}</p>
      <p className="text-xs text-[var(--color-text-secondary)]">{t("gov_weights_quorum_note")}</p>
      {unweighed.length > 0 && <p>{t("gov_weights_missing").replace("{units}", unweighed.join(", "))}</p>}
    </div>
  );
}
