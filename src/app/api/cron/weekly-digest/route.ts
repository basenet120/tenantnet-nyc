import { createHash, timingSafeEqual } from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { sendWeeklyDigest } from "@/lib/email";
import { clearOldMessages } from "@/lib/messages";
import { postUrl } from "@/lib/notifications";
import { resolveRole, viewerFor } from "@/lib/permissions";
import { postVisibilityWhere } from "@/lib/post-filters";
import { MEMBERSHIP_ROLE } from "@/lib/roles";

/**
 * Called once a week by the "weekly-digest" schedule in vercel.json. Vercel sends
 * "Authorization: Bearer $CRON_SECRET" with it. With no secret configured nobody is let
 * in: comparing against `Bearer ${undefined}` would accept "Bearer undefined".
 */
function isCron(request: NextRequest): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) {
    console.error("[cron] CRON_SECRET is not set — refusing to run the weekly digest");
    return false;
  }
  // Hashing both sides gives equal lengths, so the comparison takes the same time either way.
  const digest = (value: string) => createHash("sha256").update(value).digest();
  return timingSafeEqual(digest(request.headers.get("authorization") ?? ""), digest(`Bearer ${secret}`));
}

export async function GET(request: NextRequest) {
  if (!isCron(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  // Nothing to do with the digest: this is what runs once a week, whether or not anybody
  // writes a message in the meantime. A failure must not keep the digests back.
  await clearOldMessages().catch(() => console.error("[messages] Could not clear old messages"));

  const oneWeekAgo = new Date();
  oneWeekAgo.setDate(oneWeekAgo.getDate() - 7);

  // Everyone who asked for the digest of a building they have a role in: one digest for each
  // such building. A system admin belongs to none and gets none.
  const memberships = await prisma.adminMembership.findMany({
    where: { notifyDigest: true, admin: { isSystemAdmin: false } },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { ...MEMBERSHIP_ROLE, admin: { select: { email: true } }, building: { select: { name: true } } },
  });

  let sentCount = 0;

  for (const membership of memberships) {
    const admin = { email: membership.admin.email, building: membership.building };
    // Each digest holds what its reader may see on the site with the role it has in that
    // building: no private posts for a management rep.
    const posts = await prisma.post.findMany({
      where: {
        AND: [
          postVisibilityWhere(viewerFor(resolveRole(membership), membership.buildingId)),
          { createdAt: { gte: oneWeekAgo } },
        ],
      },
      select: { id: true, title: true, createdAt: true, section: { select: { name: true } } },
      orderBy: { createdAt: "desc" },
    });

    // Counts the digests Resend accepted: none without RESEND_API_KEY.
    sentCount += await sendWeeklyDigest(
      admin.email,
      posts.map((p) => ({
        title: p.title,
        sectionName: p.section.name,
        createdAt: p.createdAt,
        url: postUrl(p.id),
      })),
      admin.building?.name ?? "Your Building",
    );
  }

  return NextResponse.json({ sent: sentCount });
}
