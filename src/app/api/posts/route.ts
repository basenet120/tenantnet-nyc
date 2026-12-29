import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { getSession, sessionBuildingId } from "@/lib/auth";
import { afterResponse } from "@/lib/after-response";
import { notifyNewPost } from "@/lib/notifications";
import { postColumns, postLevelsFor, readPostInput } from "@/lib/post-input";
import { callerKey, enforceRateLimitFor } from "@/lib/rate-limit";
import { signature } from "@/lib/roles";

// A post in another language is two calls to the translation model, and every post is
// something the whole building is shown.
const POST_RATE_LIMIT = { limit: 20, windowMs: 60 * 60 * 1000 };

export async function POST(request: Request) {
  const session = await getSession();
  if (!session || (session.type !== "unit" && session.type !== "admin")) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  // An admin posts with a role that may: a management rep reads the posts open to it and
  // comments on them, and does not post. The dashboard never offered them the button; this
  // is the same rule, enforced.
  if (session.type === "admin" && postLevelsFor(session).length === 0) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const buildingId = sessionBuildingId(session);
  if (!buildingId) {
    return NextResponse.json({ error: "No building context" }, { status: 400 });
  }

  const input = await readPostInput(session, buildingId, await request.json().catch(() => null));
  if ("refusal" in input) return input.refusal;

  // Counted per unit or admin, once the post is known to be valid.
  const limited = enforceRateLimitFor(callerKey(session), "post", POST_RATE_LIMIT);
  if (limited) {
    return NextResponse.json(
      { error: "Too many posts. Please try again later." },
      { status: 429, headers: { "Retry-After": String(limited.retryAfterSeconds) } },
    );
  }

  const post = await prisma.post.create({
    data: {
      ...(await postColumns(session, input)),
      buildingId,
      // An admin's post is signed with the role it is written in.
      ...(session.type === "admin" ? { adminId: session.adminId, ...signature(session) } : { unitId: session.unitId }),
      images: { create: input.imageUrls.map((url) => ({ url })) },
      recipients: { create: input.recipientUnitIds.map((unitId) => ({ unitId })) },
    },
  });

  // Emails to the units and admins who asked for them and may see this post. Nobody but
  // its author sees a draft, so nobody is told of one until it is posted.
  if (post.visibility !== "draft") {
    await afterResponse(() => notifyNewPost(post.id));
  }

  return NextResponse.json({ id: post.id });
}
