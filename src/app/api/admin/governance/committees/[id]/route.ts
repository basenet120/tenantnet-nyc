import { NextResponse } from "next/server";
import { audited } from "@/lib/audit-log";
import { committeeInput, seatsOf, takenName } from "@/lib/committees";
import { committeeWhere, governanceKeeper, namesRow, notFoundResponse, readInput } from "@/lib/governance";

type Context = { params: Promise<{ id: string }> };

/** Changes a committee: `{ name, unitIds }`, its name and every unit that sits on it from now on. */
export async function PUT(request: Request, { params }: Context) {
  const who = await governanceKeeper("association");
  if ("refusal" in who) return who.refusal;
  const { session, buildingId } = who;

  const read = await readInput(request, committeeInput);
  if ("refusal" in read) return read.refusal;
  const { name, unitIds } = read.input;

  const { id } = await params;
  if (!namesRow(id)) return notFoundResponse("Committee");
  try {
    const missing = await audited(session, async (tx, record) => {
      const now = await tx.committee.findFirst({ where: { AND: [{ id }, committeeWhere(session)] }, select: { name: true, seats: { select: { unitId: true, ownerSince: true } } } });
      if (!now) return "Committee";
      const seats = await seatsOf(tx, buildingId, unitIds);
      if (!seats) return "Unit";
      // Saved as it is already: nothing changed, so nothing is recorded.
      const written = (all: { unitId: string; ownerSince: Date }[]) => all.map((seat) => `${seat.unitId} ${seat.ownerSince.getTime()}`).sort().join();
      if (now.name === name && written(now.seats) === written(seats)) return null;
      await tx.committeeSeat.deleteMany({ where: { committeeId: id } });
      await tx.committee.update({ where: { id }, data: { name, seats: { create: seats } } });
      await record({ kind: "committee_changed", buildingId, subjectId: id });
      return null;
    });
    return missing ? notFoundResponse(missing) : NextResponse.json({ ok: true });
  } catch (error) {
    const taken = takenName(error);
    if (taken) return taken;
    throw error;
  }
}

/** Removes a committee, with its seats. */
export async function DELETE(_request: Request, { params }: Context) {
  const who = await governanceKeeper("association");
  if ("refusal" in who) return who.refusal;
  const { session, buildingId } = who;

  const { id } = await params;
  if (!namesRow(id)) return notFoundResponse("Committee");
  const removed = await audited(session, async (tx, record) => {
    if ((await tx.committee.count({ where: { AND: [{ id }, committeeWhere(session)] } })) === 0) return false;
    await record({ kind: "committee_removed", buildingId, subjectId: id });
    await tx.committee.delete({ where: { id } });
    return true;
  });
  return removed ? NextResponse.json({ ok: true }) : notFoundResponse("Committee");
}
