import { NextResponse } from "next/server";
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "./db";
import { HELD_BY, Refused, committeeWhere, householdsIn, namesRow, officeWhere, textOf } from "./governance";
import { GOVERNANCE_LIMITS, OFFICES, type OfficeCode } from "./governance-limits";
import type { PostViewer } from "./post-filters";

// Who holds an office and who sits on a committee: units, by label, never people. Both are
// records and grant nothing.

/** What a request that adds or changes a committee may store. */
export function committeeInput({ name, unitIds }: Record<string, unknown>) {
  if (!Array.isArray(unitIds) || unitIds.length > 500 || !unitIds.every(namesRow)) throw new Refused("The units of the committee must be a list");
  return { name: textOf(name, "A name", GOVERNANCE_LIMITS.committeeName, { required: true }), unitIds: [...new Set<string>(unitIds)] };
}

/** The seats of `unitIds`, each for the household that has the unit now, or null if one of them is not a unit of the building. */
export async function seatsOf(tx: Prisma.TransactionClient, buildingId: string, unitIds: string[]) {
  const units = await tx.unit.findMany({ where: { id: { in: unitIds }, buildingId }, select: { id: true, qrTokenCreatedAt: true } });
  return units.length === unitIds.length ? units.map((unit) => ({ unitId: unit.id, ownerSince: unit.qrTokenCreatedAt })) : null;
}

/** The answer for a name another committee of the building has, if that is what `error` says. */
export const takenName = (error: unknown): NextResponse | null =>
  (error as { code?: string })?.code === "P2002" ? NextResponse.json({ error: "There is a committee with that name already" }, { status: 409 }) : null;

export type HeldOffice = { office: OfficeCode; unitId: string; unit: string; electedOn: Date };

/** The offices `viewer` is shown that a household still in its unit holds. */
export async function listOffices(viewer: PostViewer): Promise<HeldOffice[]> {
  const held = householdsIn(await prisma.officeHolder.findMany({ where: officeWhere(viewer), select: { office: true, electedOn: true, ...HELD_BY } }));
  return OFFICES.flatMap((office) => held.filter((one) => one.office === office).map((one) => ({ office, unitId: one.unitId, unit: one.unit.label, electedOn: one.electedOn })));
}

export type ShownCommittee = { id: string; name: string; units: { id: string; label: string }[] };

/** The committees `viewer` is shown, each with the households that sit on it and are still in their unit. */
export async function listCommittees(viewer: PostViewer): Promise<ShownCommittee[]> {
  const committees = await prisma.committee.findMany({ where: committeeWhere(viewer), orderBy: { name: "asc" }, select: { id: true, name: true, seats: { select: HELD_BY } } });
  return committees.map(({ id, name, seats }) => ({
    id,
    name,
    units: householdsIn(seats)
      .map((seat) => ({ id: seat.unitId, label: seat.unit.label }))
      .sort((a, b) => a.label.localeCompare(b.label, "en", { numeric: true })),
  }));
}
