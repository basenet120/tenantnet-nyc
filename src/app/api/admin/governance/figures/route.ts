import { NextResponse } from "next/server";
import { audited } from "@/lib/audit-log";
import { figureInput } from "@/lib/figures";
import { boardKeeper, modeWhileWriting, notFoundResponse, readInput } from "@/lib/governance";
import { GOVERNANCE_LIMITS } from "@/lib/governance-limits";

/** Adds a line to a board's figures: `{ kind, year, name, planned, actual }`, amounts typed as text. */
export async function POST(request: Request) {
  const who = await boardKeeper();
  if ("refusal" in who) return who.refusal;
  const { session, buildingId } = who;

  const read = await readInput(request, figureInput);
  if ("refusal" in read) return read.refusal;

  const result = await audited(session, async (tx, record) => {
    // One at a time for each building: two requests cannot both take the last place.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`figures:${buildingId}`}))`;
    if (!(await modeWhileWriting(tx, buildingId))) return "Building";
    if ((await tx.financialFigure.count({ where: { buildingId } })) >= GOVERNANCE_LIMITS.figuresPerBuilding) return null;
    const line = await tx.financialFigure.create({ data: { ...read.input, buildingId, updatedByRole: session.role }, select: { id: true } });
    await record({ kind: "figure_added", buildingId, subjectId: line.id, details: { year: String(read.input.year) } });
    return line;
  });
  if (result === null) return NextResponse.json({ error: `A building keeps at most ${GOVERNANCE_LIMITS.figuresPerBuilding} lines` }, { status: 409 });
  return typeof result === "string" ? notFoundResponse(result) : NextResponse.json(result, { status: 201 });
}
