import { NextResponse } from "next/server";
import { getSession, sessionBuildingId } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { canSeeTenantNames, postVisibilityWhere } from "@/lib/post-filters";

export async function GET() {
  const session = await getSession();
  if (!session || session.type !== "admin") {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const buildingId = sessionBuildingId(session);

  // SECURITY: never return the full Unit row. It contains qrToken (the tenant's login
  // credential — scanning it logs you in as that unit) and passwordHash. Select only the
  // fields the admin UI needs, and expose qrToken ONLY to the roles that print QR codes
  // (system_admin, tenant_rep) — never to mgmt_rep (the management side, the threat actor).
  const canSeeQrTokens = session.role === "system_admin" || session.role === "tenant_rep";

  // Only a system admin outside any building lists every building's units. A building admin
  // whose building is gone (building_id null) lists none.
  if (!buildingId && session.role !== "system_admin") {
    return NextResponse.json([]);
  }

  // The counts follow the post visibility rule, so they cannot tell a management rep that a
  // unit has private posts. Which units have registered is for the tenant side only.
  const visiblePosts = postVisibilityWhere(session);

  const units = await prisma.unit.findMany({
    where: buildingId ? { buildingId } : {},
    orderBy: [{ floor: "asc" }, { letter: "asc" }],
    select: {
      id: true,
      floor: true,
      letter: true,
      label: true,
      isRegistered: canSeeTenantNames(session),
      qrToken: canSeeQrTokens,
      _count: {
        select: {
          posts: { where: visiblePosts },
          comments: { where: { post: visiblePosts } },
        },
      },
    },
  });

  return NextResponse.json(units);
}
