import { NextResponse } from "next/server";
import { audited } from "@/lib/audit-log";
import { getSession } from "@/lib/auth";
import { namesRow, notFoundResponse, readInput, Refused } from "@/lib/governance";
import { GOVERNANCE_MODES, isOneOf, type ActiveMode } from "@/lib/governance-limits";
import { can } from "@/lib/permissions";

type Mode = ActiveMode | "none";

/** The modes whose records follow the same rules about who reads them. */
const sameKind = (mode: Mode): Mode[] => (mode === "association" ? ["association"] : ["coop", "condo"]);

/**
 * Sets how a building governs itself: `{ mode }`, "none" or one of GOVERNANCE_MODES. Going
 * back to none hides everything and deletes nothing. An association does not become a
 * board, or the other way round, once either has a meeting or a motion: in a board mode
 * management reads some of them, and an association's were written on the promise that it
 * may not. That holds with a stop at "none" on the way, because each row keeps its mode.
 *
 * Closed sessions are not counted: a refusal for one would tell the caller, who does not
 * read them, that there is one. They stay a board's, and are shown in a board mode only.
 */
export async function PUT(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await getSession();
  if (!session || session.type !== "admin" || !can(session, "manage_buildings")) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const read = await readInput(request, ({ mode }): Mode => {
    if (mode === "none" || isOneOf(GOVERNANCE_MODES, mode)) return mode;
    throw new Refused("Choose one of the modes offered");
  });
  if ("refusal" in read) return read.refusal;
  const mode = read.input;

  const { id: buildingId } = await params;
  if (!namesRow(buildingId)) return notFoundResponse("Building");
  const result = await audited(session, async (tx, record) => {
    if ((await tx.building.count({ where: { id: buildingId } })) === 0) return "not_found";
    // Whoever writes in the building's governance holds this row (modeWhileWriting), so
    // nothing is written in the old mode while it changes.
    await tx.$executeRaw`INSERT INTO "building_governance" ("id", "building_id") VALUES (${crypto.randomUUID()}, ${buildingId}) ON CONFLICT ("building_id") DO NOTHING`;
    await tx.$queryRaw`SELECT 1 FROM "building_governance" WHERE "building_id" = ${buildingId} FOR UPDATE`;
    const now = await tx.buildingGovernance.findUniqueOrThrow({ where: { buildingId }, select: { mode: true } });
    if (now.mode === mode) return "done";
    if (mode !== "none") {
      const others = { buildingId, mode: { notIn: sameKind(mode) } };
      if ((await tx.meeting.count({ where: { ...others, closed: false } })) + (await tx.motion.count({ where: others })) > 0) return "has_records";
    }
    await tx.buildingGovernance.update({ where: { buildingId }, data: { mode } });
    await record({ kind: "governance_mode_changed", buildingId, details: { from: { code: `mode_${now.mode}` }, to: { code: `mode_${mode}` } } });
    return "done";
  });
  if (result === "not_found") return notFoundResponse("Building");
  if (result === "has_records") {
    return NextResponse.json({ error: "This building has meetings or motions of its present kind. An association cannot become a board, or a board an association, once it does." }, { status: 409 });
  }
  return NextResponse.json({ mode });
}
