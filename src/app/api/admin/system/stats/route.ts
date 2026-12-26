import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { getSession } from "@/lib/auth";
import { can } from "@/lib/permissions";
import { countedInEveryBuilding } from "@/lib/post-filters";

export async function GET() {
  const session = await getSession();
  if (!session || session.type !== "admin" || !can(session, "manage_buildings")) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const [buildings, posts, signups] = await Promise.all([
    prisma.building.count(),
    // Like the counts on the system pages: a number that included drafts and posts to named
    // units would say that they exist.
    prisma.post.count({ where: countedInEveryBuilding(session) }),
    prisma.buildingSignup.count({ where: { status: "pending" } }),
  ]);

  return NextResponse.json({ buildings, posts, pendingSignups: signups });
}
