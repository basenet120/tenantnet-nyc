import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { afterResponse } from "@/lib/after-response";
import { getSession } from "@/lib/auth";
import { notifyStatusChange } from "@/lib/notifications";
import { canViewPost } from "@/lib/post-filters";
import { PostStatus } from "@/generated/prisma/client";

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await getSession();
  if (!session || session.type !== "admin") {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  // mgmt_rep cannot moderate
  if (session.role === "mgmt_rep") {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const { id } = await params;

  if (!(await canViewPost(session, id))) {
    return NextResponse.json({ error: "Post not found" }, { status: 404 });
  }

  const body = await request.json().catch(() => null);
  const { action, value } = (body ?? {}) as { action?: string; value?: string | boolean };

  if (!action) {
    return NextResponse.json({ error: "Missing action" }, { status: 400 });
  }

  switch (action) {
    case "pin": {
      const post = await prisma.post.update({
        where: { id },
        data: { isPinned: true },
      });
      return NextResponse.json(post);
    }

    case "unpin": {
      const post = await prisma.post.update({
        where: { id },
        data: { isPinned: false },
      });
      return NextResponse.json(post);
    }

    case "status": {
      if (!value || typeof value !== "string" || !Object.values(PostStatus).includes(value as PostStatus)) {
        return NextResponse.json(
          { error: "Invalid status value" },
          { status: 400 },
        );
      }
      const newStatus = value as PostStatus;
      // Read first, so that a status set to what it already was is not announced as a change.
      const before = await prisma.post.findUnique({ where: { id }, select: { status: true } });
      const post = await prisma.post.update({
        where: { id },
        data: { status: newStatus },
      });
      if (before && before.status !== newStatus) {
        await afterResponse(() => notifyStatusChange(id, before.status, newStatus, session.email));
      }
      return NextResponse.json(post);
    }

    case "delete": {
      await prisma.post.delete({ where: { id } });
      return NextResponse.json({ success: true });
    }

    default:
      return NextResponse.json(
        { error: "Unknown action. Valid actions: pin, unpin, status, delete" },
        { status: 400 },
      );
  }
}
