import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { getSession } from "@/lib/auth";
import { canSeeTenantNames, postVisibilityWhere } from "@/lib/post-filters";

export async function GET() {
  const session = await getSession();
  if (!session || session.type !== "admin") {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  // SECURITY: mgmt_rep is the management side — the party tenants organize against. They must
  // not see a post that is not open to the whole building (e.g. organizing plans, landlord
  // complaints), nor the first name of the tenant behind a post (the app attributes posts to
  // units, not people, by design). Both rules live in post-filters.ts, which also keeps a
  // draft and a post to named units from every admin.
  const posts = await prisma.post.findMany({
    where: postVisibilityWhere(session),
    orderBy: { createdAt: "desc" },
    include: {
      // Not the whole row: a section's place in the building's order would show a
      // management rep, by a gap, that a section it is not shown comes in between.
      section: { select: { id: true, name: true, slug: true, hasIssueTracking: true, tenantOnly: true } },
      unit: { select: { id: true, label: true, firstName: canSeeTenantNames(session) } },
      admin: { select: { id: true, email: true, name: true, role: true } },
    },
  });

  return NextResponse.json(posts);
}
