import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { getSession, sessionBuildingId } from "@/lib/auth";
import { sectionVisibilityWhere } from "@/lib/post-filters";

export async function GET() {
  const session = await getSession();

  // SECURITY: sections are building-scoped. Previously an unauthenticated caller (no session →
  // no buildingId → `where: {}`) received every building's sections. Require a session, and a
  // building context, so a caller only ever sees their own building's sections.
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  if (!sessionBuildingId(session)) {
    // e.g. a platform system_admin with no building context — nothing to scope to here.
    return NextResponse.json([]);
  }

  // Through the rule for sections: a management rep is not given a tenant-only section, so
  // `tenantOnly` is false on every section it is, and so is `mutualAid`: a mutual-aid
  // section is always tenant-only.
  const sections = await prisma.section.findMany({
    where: sectionVisibilityWhere(session),
    orderBy: { sortOrder: "asc" },
    select: {
      id: true,
      name: true,
      slug: true,
      hasIssueTracking: true,
      tenantOnly: true,
      mutualAid: true,
    },
  });

  return NextResponse.json(sections);
}
