import type { Prisma } from "@/generated/prisma/client";
import { Refused, namesRow, weighedUnitWhere } from "./governance";
import { GOVERNANCE_LIMITS, type ActiveMode, type BoardMode } from "./governance-limits";
import type { PostViewer } from "./post-filters";
import { fromWeight, toWeight, type Weight } from "./votes";

// What a unit's vote weighs: one in an association, its shares in a co-op, its percent of
// the common interest in a condo. A unit with no weight cannot vote. Weights are copied onto
// a motion when it opens (openMotion() in ./motions.ts); changing one here moves no motion.

type Db = Prisma.TransactionClient;

const ONE: Weight = BigInt(10_000);
const NONE: Weight = BigInt(0);

export const sum = (weights: Weight[]): Weight => weights.reduce((total, weight) => total + weight, NONE);

/** A weight as people read it: "250", "2.5312". */
export const weightText = (weight: Weight): string => fromWeight(weight).replace(/\.?0+$/, "");

type Stored = { shares: number | null; percent: { toFixed(digits: number): string } | null } | null;

/** A unit's weight in `mode`, or null when none is entered for it. */
function weightIn(mode: ActiveMode, stored: Stored): Weight | null {
  if (mode === "association") return ONE;
  const value = mode === "coop" ? stored?.shares : stored?.percent;
  return value === null || value === undefined ? null : toWeight(value);
}

export type Voter = { unitId: string; unitLabel: string; accountSince: Date; weight: Weight };

/**
 * Who could vote in a building at this moment: its registered units that have a weight. And
 * what that leaves out: `unweighed`, every unit with no weight whether or not it has
 * registered, and `entered`, the weight of all units next to the weight of those voters.
 */
export async function votersIn(db: Db, buildingId: string, mode: ActiveMode): Promise<{ voters: Voter[]; unweighed: string[]; entered: Weight; voting: Weight }> {
  const units = await db.unit.findMany({
    where: { buildingId },
    orderBy: [{ floor: "asc" }, { label: "asc" }],
    select: { id: true, label: true, isRegistered: true, qrTokenCreatedAt: true, weight: { select: { shares: true, percent: true } } },
  });
  const weighed = units.map((unit) => ({ unit, weight: weightIn(mode, unit.weight) }));
  const voters = weighed.flatMap(({ unit, weight }) => (unit.isRegistered && weight !== null ? [{ unitId: unit.id, unitLabel: unit.label, accountSince: unit.qrTokenCreatedAt, weight }] : []));
  return {
    voters,
    unweighed: weighed.flatMap(({ unit, weight }) => (weight === null ? [unit.label] : [])),
    entered: sum(weighed.map(({ weight }) => weight ?? NONE)),
    voting: sum(voters.map((voter) => voter.weight)),
  };
}

/** Every unit of the board's building with the weight entered for it ("" for none), for whoever enters them. */
export async function listWeights(db: Db, viewer: PostViewer, mode: BoardMode): Promise<{ unitId: string; label: string; weight: string }[]> {
  const units = await db.unit.findMany({
    where: weighedUnitWhere(viewer),
    orderBy: [{ floor: "asc" }, { label: "asc" }],
    select: { id: true, label: true, weight: { select: { shares: true, percent: true } } },
  });
  return units.map((unit) => {
    const weight = weightIn(mode, unit.weight);
    return { unitId: unit.id, label: unit.label, weight: weight === null ? "" : weightText(weight) };
  });
}

/** One weight as it was typed: whole shares, or a percent with at most four decimals. Empty: none. */
function typedWeight(mode: BoardMode, value: unknown): Weight | null {
  if (value === "" || value === null) return null;
  if (mode === "coop") {
    const shares = typeof value === "string" && /^\d{1,8}$/.test(value) ? Number(value) : 0;
    if (shares < 1 || shares > GOVERNANCE_LIMITS.sharesPerUnit) throw new Refused(`Shares are a whole number from 1 to ${GOVERNANCE_LIMITS.sharesPerUnit}`);
    return BigInt(shares) * ONE;
  }
  const digits = typeof value === "string" && /^(\d{1,3})(?:\.(\d{1,4}))?$/.exec(value);
  const percent = digits ? BigInt(digits[1] + (digits[2] ?? "").padEnd(4, "0")) : NONE;
  if (percent <= NONE || percent > BigInt(100) * ONE) throw new Refused("A percent is a number above 0 and up to 100, with at most four decimals");
  return percent;
}

/** What a request that enters weights may store: `{ weights: [{ unitId, weight }] }`, each unit once. */
export function weightsInput(mode: BoardMode, { weights }: Record<string, unknown>): Map<string, Weight | null> {
  if (!Array.isArray(weights) || weights.length === 0 || weights.length > 1000) throw new Refused("Send a list of units with their weights");
  const typed = new Map<string, Weight | null>();
  for (const line of weights as unknown[]) {
    const { unitId, weight } = (line ?? {}) as { unitId?: unknown; weight?: unknown };
    if (!namesRow(unitId) || typed.has(unitId)) throw new Refused("Name each unit once");
    typed.set(unitId, typedWeight(mode, weight));
  }
  return typed;
}
