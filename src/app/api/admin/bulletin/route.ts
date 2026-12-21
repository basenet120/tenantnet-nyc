import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { afterResponse } from "@/lib/after-response";
import { getSession, sessionBuildingId } from "@/lib/auth";
import { CONTENT_LIMITS } from "@/lib/constants";
import { notifyNewPost } from "@/lib/notifications";
import { can } from "@/lib/permissions";
import { sectionVisibilityWhere } from "@/lib/post-filters";
import { signature } from "@/lib/roles";

export async function POST(request: Request) {
  const session = await getSession();
  if (!session || session.type !== "admin") {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  // A bulletin is a post: only a role that holds "post" writes one.
  if (!can(session, "post")) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const buildingId = sessionBuildingId(session);
  if (!buildingId) {
    return NextResponse.json({ error: "No building context" }, { status: 400 });
  }

  const body = await request.json().catch(() => null);
  const { title, content, sectionId } = (body ?? {}) as Record<string, unknown>;

  if (
    typeof title !== "string" || !title.trim() ||
    typeof content !== "string" || !content.trim() ||
    typeof sectionId !== "string" || !sectionId
  ) {
    return NextResponse.json(
      { error: "Missing required fields: title, content, sectionId" },
      { status: 400 },
    );
  }

  // Postgres cannot store a NUL character in text, or look one up.
  if ([title, content, sectionId].some((text) => text.includes("\0"))) {
    return NextResponse.json({ error: "Text cannot contain a NUL character" }, { status: 400 });
  }

  // A bulletin is a post: the same limits as POST /api/posts.
  if (title.length > CONTENT_LIMITS.postTitle || content.length > CONTENT_LIMITS.postBody) {
    return NextResponse.json(
      { error: `Maximum ${CONTENT_LIMITS.postTitle} characters for the title and ${CONTENT_LIMITS.postBody} for the body` },
      { status: 400 },
    );
  }

  // A section of another building, and one this admin is not shown, are not found.
  const section = await prisma.section.findFirst({
    where: { AND: [{ id: sectionId, buildingId }, sectionVisibilityWhere(session)] },
    select: { id: true },
  });
  if (!section) {
    return NextResponse.json({ error: "Section not found" }, { status: 404 });
  }

  const post = await prisma.post.create({
    data: {
      title,
      body: content,
      sectionId,
      buildingId,
      adminId: session.adminId,
      // Signed with the role it is written in.
      ...signature(session),
      isPinned: false,
    },
  });

  // Emails to the units that asked for bulletins, and to the admins who have posts forwarded.
  await afterResponse(() => notifyNewPost(post.id));

  return NextResponse.json({ id: post.id });
}
