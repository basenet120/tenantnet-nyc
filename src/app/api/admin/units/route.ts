import { NextResponse } from "next/server";
import { getSession, sessionBuildingId } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { can } from "@/lib/permissions";
import { canSeeTenantNames, postVisibilityWhere } from "@/lib/post-filters";

export async function GET() {
  const session = await getSession();
  if (!session || session.type !== "admin") {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  // A system admin who has entered no building is given no units: entering one is recorded
  // in its admin log, and a list of every building's door codes would be a way around that.
  const buildingId = sessionBuildingId(session);
  if (!buildingId) {
    return NextResponse.json({ error: "No building context" }, { status: 400 });
  }

  // SECURITY: never return the full Unit row. It contains qrToken (the tenant's login
  // credential — scanning it logs you in as that unit) and passwordHash. Select only the
  // fields the admin UI needs, and expose qrToken ONLY to a role that holds "door_codes"
  // (the tenant rep, a system admin) — never to the management side (the threat actor),
  // where no role can hold it.
  const canSeeQrTokens = can(session, "door_codes");

  // The counts follow the post visibility rule, so they cannot tell a management rep that a
  // unit has private posts. Which units have registered is for the tenant side only.
  const visiblePosts = postVisibilityWhere(session);

  const units = await prisma.unit.findMany({
    where: { buildingId },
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
