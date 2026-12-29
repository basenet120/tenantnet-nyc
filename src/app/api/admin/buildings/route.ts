import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { can } from "@/lib/permissions";

/**
 * The buildings the caller can put its session in, for the building switcher: the ones it
 * has a role in, or every building for a system admin. Only what the switcher shows: the
 * name and the address, and which one the session is in now.
 */
export async function GET() {
  const session = await getSession();
  if (!session || session.type !== "admin") {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const buildings = await prisma.building.findMany({
    // A system admin: every building. Anyone else: those the account has a role in.
    where: can(session, "manage_buildings") ? {} : { memberships: { some: { adminId: session.adminId } } },
    select: { id: true, name: true, address: true, borough: true },
    orderBy: [{ name: "asc" }, { id: "asc" }],
  });

  return NextResponse.json(buildings.map((building) => ({ ...building, current: building.id === session.buildingId })));
}
