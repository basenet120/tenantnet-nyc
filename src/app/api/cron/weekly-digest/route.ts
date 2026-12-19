import { createHash, timingSafeEqual } from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { sendWeeklyDigest } from "@/lib/email";
import { postUrl } from "@/lib/notifications";
import { postVisibilityWhere } from "@/lib/post-filters";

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

  const oneWeekAgo = new Date();
  oneWeekAgo.setDate(oneWeekAgo.getDate() - 7);

  // Get all admins who want digest
  const admins = await prisma.admin.findMany({
    where: { notifyDigest: true, buildingId: { not: null } },
    select: { email: true, role: true, buildingId: true, building: { select: { name: true } } },
  });

  let sentCount = 0;

  for (const admin of admins) {
    // Each digest holds what its reader may see on the site: no private posts for a management rep.
    const posts = await prisma.post.findMany({
      where: {
        AND: [
          postVisibilityWhere({ type: "admin", role: admin.role, buildingId: admin.buildingId }),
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
