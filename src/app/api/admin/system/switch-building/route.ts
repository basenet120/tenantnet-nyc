import { NextRequest, NextResponse } from "next/server";
import { audited } from "@/lib/audit-log";
import { getSession } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { COOKIE_NAME } from "@/lib/constants";
import { can } from "@/lib/permissions";
import { cookies } from "next/headers";

export async function POST(req: NextRequest) {
  const session = await getSession();
  if (!session || session.type !== "admin" || !can(session, "manage_buildings")) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { buildingId } = await req.json();

  // null clears the building context (back to system view); anything else names a building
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
  const cookieStore = await cookies();
  const token = cookieStore.get(COOKIE_NAME)?.value;
  const from = session.buildingId;
  if (token && from !== buildingId) {
    await audited(session, async (tx, record) => {
      await tx.session.update({
        where: { token },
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
