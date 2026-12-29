import { NextResponse } from "next/server";
import { audited } from "@/lib/audit-log";
import { getSession, sessionBuildingId } from "@/lib/auth";
import { KEEPER_RATE_LIMIT, mutualAidReader, readResourceInput } from "@/lib/mutual-aid";
import { MUTUAL_AID_LIMITS } from "@/lib/mutual-aid-limits";
import { callerKey, enforceRateLimitFor } from "@/lib/rate-limit";

// A building's list of local resources is kept by its tenant rep, and by a system admin
// who has entered the building. Each change is recorded in the audit log as having
// happened and nothing more: an entry of the log cannot be removed, a resource's name is
// free text, and a name that turned out to be a person's would be kept for good.

/** Adds an entry to the list of the caller's building. */
export async function POST(request: Request) {
  const session = await getSession();
  if (!session || session.type !== "admin") {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (mutualAidReader(session) !== "keeper") {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  // A system admin keeps a building's list after entering it: there is no list of every building.
  const buildingId = sessionBuildingId(session);
  if (!buildingId) {
    return NextResponse.json({ error: "Enter a building first" }, { status: 400 });
  }

  const input = readResourceInput(await request.json().catch(() => null));
  if ("refusal" in input) return input.refusal;

  const limited = enforceRateLimitFor(callerKey(session), "mutual-aid-keeper", KEEPER_RATE_LIMIT);
  if (limited) {
    return NextResponse.json(
      { error: "Too many changes. Please try again later." },
      { status: 429, headers: { "Retry-After": String(limited.retryAfterSeconds) } },
    );
  }

  const resource = await audited(session, async (tx, record) => {
    // One at a time for each building: two requests cannot both take the last place.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`resources:${buildingId}`}))`;
    if ((await tx.localResource.count({ where: { buildingId } })) >= MUTUAL_AID_LIMITS.resourcesPerBuilding) return null;
    const resource = await tx.localResource.create({
      data: { ...input, buildingId },
      select: { id: true, name: true, description: true, phone: true, address: true, url: true },
    });
    await record({ kind: "resource_added", buildingId, subjectId: resource.id });
    return resource;
  });
  if (!resource) {
    return NextResponse.json(
      { error: `The list is full: it holds ${MUTUAL_AID_LIMITS.resourcesPerBuilding} entries. Remove one to add another.` },
      { status: 409 },
    );
  }

  return NextResponse.json(resource, { status: 201 });
}
