import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { getSession, sessionBuildingId } from "@/lib/auth";
import { CONTENT_LIMITS } from "@/lib/constants";

export async function POST(request: Request) {
  const session = await getSession();
  if (!session || session.type !== "admin") {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  // mgmt_rep cannot create bulletins
  if (session.role === "mgmt_rep") {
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

  // A bulletin is a post: the same limits as POST /api/posts.
  if (title.length > CONTENT_LIMITS.postTitle || content.length > CONTENT_LIMITS.postBody) {
    return NextResponse.json(
      { error: `Maximum ${CONTENT_LIMITS.postTitle} characters for the title and ${CONTENT_LIMITS.postBody} for the body` },
      { status: 400 },
    );
  }

  // Verify section belongs to building
  const section = await prisma.section.findUnique({ where: { id: sectionId } });
  if (!section || section.buildingId !== buildingId) {
    return NextResponse.json({ error: "Section not found" }, { status: 404 });
  }

  const post = await prisma.post.create({
    data: {
      title,
      body: content,
      sectionId,
      buildingId,
      adminId: session.adminId,
      isPinned: false,
    },
  });

  return NextResponse.json({ id: post.id });
}
