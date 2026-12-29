import { NextRequest, NextResponse } from "next/server";
import { audited } from "@/lib/audit-log";
import { getSession, sessionTokenHash } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { COOKIE_NAME } from "@/lib/constants";
import { can } from "@/lib/permissions";
import { cookies } from "next/headers";

/**
 * Puts the caller's session in another building: `{ buildingId }`.
 *
 * A system admin enters any building, or none (`null`: back to the system pages). It has a
 * role in none of them, so tenants are told in their building's audit log when it comes and
 * when it goes.
 *
 * Any other admin goes to another building it has a role in, and is refused anything else
 * as before there was anywhere for it to go (401). Going there is not recorded: an account
 * with a role in a building is no visitor there. It can read that building whenever it
 * signs in, and what the log records is that it was given the role.
 */
export async function POST(req: NextRequest) {
  const session = await getSession();
  if (!session || session.type !== "admin") {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const cookieStore = await cookies();
  const token = cookieStore.get(COOKIE_NAME)?.value;

  if (!can(session, "manage_buildings")) {
    const body: unknown = await req.json().catch(() => null);
    const buildingId = body !== null && typeof body === "object" ? (body as Record<string, unknown>).buildingId : undefined;
    // It is answered as it always was for anything but a building it has a role in: a
    // building it does not belong to, one that does not exist, and no building at all are
    // not told apart. (Only a system admin is ever in no building: the rules read a missing
    // building as "nothing" for everyone else.) Postgres cannot look up a NUL character.
    const membership =
      typeof buildingId !== "string" || !buildingId || buildingId.includes("\0")
        ? null
        : await prisma.adminMembership.findFirst({ where: { adminId: session.adminId, buildingId }, select: { buildingId: true } });
    if (!membership) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    if (token && session.buildingId !== membership.buildingId) {
      // The role the account has there is read when the session is next asked for.
      await prisma.session.updateMany({ where: { tokenHash: sessionTokenHash(token), adminId: session.adminId }, data: { buildingId: membership.buildingId } });
    }
    return NextResponse.json({ ok: true });
  }

  const body: unknown = await req.json().catch(() => null);
  const buildingId = body !== null && typeof body === "object" && "buildingId" in body ? body.buildingId : undefined;

  // null clears the building context (back to system view); anything else names a building.
  // Postgres cannot look up a NUL character.
  if (buildingId !== null && (typeof buildingId !== "string" || !buildingId || buildingId.includes("\0"))) {
    return NextResponse.json({ error: "buildingId must name a building, or be null" }, { status: 400 });
  }
  if (buildingId !== null) {
    // Verify building exists
    const building = await prisma.building.findUnique({
      where: { id: buildingId },
      select: { id: true },
    });
    if (!building) {
      return NextResponse.json({ error: "Building not found" }, { status: 404 });
    }
  }

  // Update session with building context
  const from = session.buildingId;
  if (token && from !== buildingId) {
    await audited(session, async (tx, record) => {
      await tx.session.update({
        where: { tokenHash: sessionTokenHash(token) },
        data: { buildingId },
      });
      // Tenants are told when someone who can read every post comes into their building,
      // and when they go. Each entry is in the log of the building it is about.
      if (from) await record({ kind: "building_left", buildingId: from });
      if (buildingId) await record({ kind: "building_entered", buildingId });
    });
  }

  return NextResponse.json({ ok: true });
}
