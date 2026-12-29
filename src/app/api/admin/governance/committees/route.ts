import { NextResponse } from "next/server";
import { audited } from "@/lib/audit-log";
import { committeeInput, seatsOf, takenName } from "@/lib/committees";
import { governanceKeeper, modeWhileWriting, notFoundResponse, readInput } from "@/lib/governance";
import { GOVERNANCE_LIMITS } from "@/lib/governance-limits";

/** Adds a committee: `{ name, unitIds }`. */
export async function POST(request: Request) {
  const who = await governanceKeeper("association");
  if ("refusal" in who) return who.refusal;
  const { session, buildingId } = who;

  const read = await readInput(request, committeeInput);
  if ("refusal" in read) return read.refusal;
  const { name, unitIds } = read.input;

  try {
    const result = await audited(session, async (tx, record) => {
      // One at a time for each building: two requests cannot both take the last place.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`committees:${buildingId}`}))`;
      if (!(await modeWhileWriting(tx, buildingId))) return "Building";
      const seats = await seatsOf(tx, buildingId, unitIds);
      if (!seats) return "Unit";
      if ((await tx.committee.count({ where: { buildingId } })) >= GOVERNANCE_LIMITS.committeesPerBuilding) return null;
      const committee = await tx.committee.create({ data: { buildingId, name, seats: { create: seats } }, select: { id: true } });
      await record({ kind: "committee_added", buildingId, subjectId: committee.id });
      return committee;
    });
    if (result === null) return NextResponse.json({ error: `A building keeps at most ${GOVERNANCE_LIMITS.committeesPerBuilding} committees` }, { status: 409 });
    return typeof result === "string" ? notFoundResponse(result) : NextResponse.json(result, { status: 201 });
  } catch (error) {
    const taken = takenName(error);
    if (taken) return taken;
    throw error;
  }
}
