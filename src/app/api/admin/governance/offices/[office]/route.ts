import { NextResponse } from "next/server";
import { audited } from "@/lib/audit-log";
import { governanceKeeper, modeWhileWriting, namesRow, notFoundResponse, readInput, Refused } from "@/lib/governance";
import { OFFICES, isOneOf } from "@/lib/governance-limits";
import { calendarDay } from "@/lib/new-york-time";

type Context = { params: Promise<{ office: string }> };

/**
 * Records the result of an election: `{ unitId, electedOn }`. The office is the unit's
 * present household's, and replaces whoever held it. It grants nothing.
 */
export async function PUT(request: Request, { params }: Context) {
  const who = await governanceKeeper("association");
  if ("refusal" in who) return who.refusal;
  const { session, buildingId } = who;

  const { office } = await params;
  if (!isOneOf(OFFICES, office)) return notFoundResponse("Office");
  const read = await readInput(request, (body) => {
    const electedOn = calendarDay(body.electedOn);
    if (!electedOn) throw new Refused("The day of the election must be a date");
    if (!namesRow(body.unitId)) throw new Refused("Choose the unit that was elected");
    return { unitId: body.unitId, electedOn };
  });
  if ("refusal" in read) return read.refusal;
  const { unitId, electedOn } = read.input;

  const recorded = await audited(session, async (tx, record) => {
    if (!(await modeWhileWriting(tx, buildingId))) return false;
    const unit = await tx.unit.findFirst({ where: { id: unitId, buildingId }, select: { label: true, qrTokenCreatedAt: true } });
    if (!unit) return false;
    const held = { unitId, ownerSince: unit.qrTokenCreatedAt, electedOn };
    // Saved as it is already: nothing changed, so nothing is recorded.
    const now = await tx.officeHolder.findUnique({ where: { buildingId_office: { buildingId, office } }, select: { unitId: true, ownerSince: true, electedOn: true } });
    if (now && now.unitId === unitId && now.ownerSince.getTime() === held.ownerSince.getTime() && now.electedOn.getTime() === electedOn.getTime()) return true;
    await tx.officeHolder.upsert({ where: { buildingId_office: { buildingId, office } }, create: { buildingId, office, ...held }, update: held });
    await record({
      kind: "office_recorded",
      buildingId,
      details: { office: { code: `office_${office}` }, unit: { unit: unit.label }, date: electedOn.toISOString().slice(0, 10) },
    });
    return true;
  });
  return recorded ? NextResponse.json({ ok: true }) : notFoundResponse("Unit");
}

/** Leaves an office vacant. */
export async function DELETE(_request: Request, { params }: Context) {
  const who = await governanceKeeper("association");
  if ("refusal" in who) return who.refusal;
  const { session, buildingId } = who;

  const { office } = await params;
  if (!isOneOf(OFFICES, office)) return notFoundResponse("Office");
  const removed = await audited(session, async (tx, record) => {
    const { count } = await tx.officeHolder.deleteMany({ where: { buildingId, office } });
    if (count === 0) return false;
    await record({ kind: "office_vacated", buildingId, details: { office: { code: `office_${office}` } } });
    return true;
  });
  return removed ? NextResponse.json({ ok: true }) : notFoundResponse("Office");
}
