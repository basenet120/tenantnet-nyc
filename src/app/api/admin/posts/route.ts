import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { getSession, sessionBuildingId } from "@/lib/auth";

export async function GET() {
  const session = await getSession();
  if (!session || session.type !== "admin") {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const buildingId = sessionBuildingId(session);

  // SECURITY: mgmt_rep is the management side — the party tenants organize against. They must
  // not see posts marked `private` (e.g. organizing plans, landlord complaints), nor the
  // first name of the tenant behind a post (the app attributes posts to units, not people, by
  // design). Restrict both for mgmt_rep; tenant_rep/system_admin retain full visibility.
  const isMgmt = session.role === "mgmt_rep";

  const posts = await prisma.post.findMany({
    where: {
      ...(buildingId ? { buildingId } : {}),
      ...(isMgmt ? { visibility: "public" } : {}),
    },
    orderBy: { createdAt: "desc" },
    include: {
      section: true,
      unit: { select: { id: true, label: true, firstName: !isMgmt } },
      admin: { select: { id: true, email: true, name: true, role: true } },
    },
  });

  return NextResponse.json(posts);
}
