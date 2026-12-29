import { NextResponse } from "next/server";
import { audited } from "@/lib/audit-log";
import { getSession, sessionBuildingId } from "@/lib/auth";
import { KEEPER_RATE_LIMIT, currentSkillListings, mutualAidReader } from "@/lib/mutual-aid";
import { callerKey, enforceRateLimitFor } from "@/lib/rate-limit";

/**
 * Removes a unit's entry from the skills directory: the tenant rep, or a system admin who
 * has entered the building. The directory is shown to a whole building and a note in it is
 * free text, so someone has to be able to take an entry down. It is recorded with the
 * unit's label, which every reader of the log could read in the directory, and without a
 * word of the entry.
 */
export async function DELETE(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await getSession();
  if (!session || session.type !== "admin") {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  // A management rep is not shown the directory, and neither is a role added later.
  if (mutualAidReader(session) !== "keeper") {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  // A system admin acts on a building's directory after entering it, never on every one.
  const buildingId = sessionBuildingId(session);
  if (!buildingId) {
    return NextResponse.json({ error: "Enter a building first" }, { status: 400 });
  }

  const limited = enforceRateLimitFor(callerKey(session), "mutual-aid-keeper", KEEPER_RATE_LIMIT);
  if (limited) {
    return NextResponse.json(
      { error: "Too many changes. Please try again later." },
      { status: 429, headers: { "Retry-After": String(limited.retryAfterSeconds) } },
    );
  }

  // An entry of another building, and one nobody is shown any more, are not found.
  const { id } = await params;
  const [listing] = await currentSkillListings(buildingId, id);
  if (!listing) {
    return NextResponse.json({ error: "Entry not found" }, { status: 404 });
  }

  await audited(session, async (tx, record) => {
    await record({ kind: "skill_listing_removed", buildingId, unitId: listing.unitId, subjectId: id, details: { unit: { unit: listing.unitLabel } } });
    await tx.skillListing.delete({ where: { id } });
  });

  return NextResponse.json({ ok: true });
}
