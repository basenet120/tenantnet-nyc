import type { Choice, Majority } from "./governance-limits";

// The arithmetic of a vote. Nothing here is a floating-point number: weights are whole
// numbers of ten-thousandths, and a threshold is compared by multiplying both sides out.
// It takes what was frozen when the motion opened and nothing else.

/** A weight in ten-thousandths: 1 is 10000n, 2.5312 is 25312n. */
export type Weight = bigint;

/** `value` as a weight. A decimal column gives it as text with toFixed(4). */
export const toWeight = (value: { toFixed(digits: number): string }): Weight => BigInt(value.toFixed(4).replace(".", ""));

/** A weight as the database takes a decimal. */
export function fromWeight(weight: Weight): string {
  const digits = weight.toString().padStart(5, "0");
  return `${digits.slice(0, -4)}.${digits.slice(-4)}`;
}

export type Counted = Record<Choice, Weight>;
export type Rules = { quorumPercent: number; majorityRule: Majority };
export type Outcome = "passed" | "failed" | "no_quorum";

/** Whether at least `percent` of `eligible` voted. Nobody eligible is no quorum. */
export function hasQuorum(voted: Weight, eligible: Weight, percent: number): boolean {
  return eligible > BigInt(0) && voted * BigInt(100) >= eligible * BigInt(percent);
}

/**
 * Whether the votes cast carry a motion. "Cast" is yes and no: an abstention counts for the
 * quorum and not here. More than half is more than half, so a tie fails; two thirds and
 * three quarters are met exactly. With no vote for it a motion never passes, which all
 * abstentions would otherwise do at two thirds of nothing.
 */
export function isCarried({ yes, no }: Pick<Counted, "yes" | "no">, rule: Majority): boolean {
  if (yes <= BigInt(0)) return false;
  const cast = yes + no;
  if (rule === "two_thirds") return yes * BigInt(3) >= cast * BigInt(2);
  if (rule === "three_quarters") return yes * BigInt(4) >= cast * BigInt(3);
  return yes * BigInt(2) > cast;
}

/** What a vote decided. Without a quorum it decided nothing, whatever the count. */
export function outcomeOf(counted: Counted, eligible: Weight, rules: Rules): Outcome {
  if (!hasQuorum(counted.yes + counted.no + counted.abstain, eligible, rules.quorumPercent)) return "no_quorum";
  return isCarried(counted, rules.majorityRule) ? "passed" : "failed";
}
