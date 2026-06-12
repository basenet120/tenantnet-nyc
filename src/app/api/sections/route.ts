import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { getSession, sessionBuildingId } from "@/lib/auth";

export async function GET() {
  const session = await getSession();

  // SECURITY: sections are building-scoped. Previously an unauthenticated caller (no session →
  // no buildingId → `where: {}`) received every building's sections. Require a session, and a
  // building context, so a caller only ever sees their own building's sections.
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const buildingId = sessionBuildingId(session);
  if (!buildingId) {
    // e.g. a platform system_admin with no building context — nothing to scope to here.
    return NextResponse.json([]);
  }

  const sections = await prisma.section.findMany({
    where: { buildingId },
    orderBy: { sortOrder: "asc" },
    select: {
      id: true,
      name: true,
      slug: true,
      hasIssueTracking: true,
    },
  });

  return NextResponse.json(sections);
}
