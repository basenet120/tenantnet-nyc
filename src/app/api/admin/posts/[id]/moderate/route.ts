import { NextResponse } from "next/server";
import { afterResponse } from "@/lib/after-response";
import { audited } from "@/lib/audit-log";
import { getSession } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { notifyStatusChange } from "@/lib/notifications";
import { can } from "@/lib/permissions";
import { canViewPost } from "@/lib/post-filters";
import { PostStatus } from "@/generated/prisma/client";

// What a post is signed with is for the pages that name its author: the answer here is the post itself.
const SIGNATURE = { authorRole: true, authorSide: true } as const;

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await getSession();
  if (!session || session.type !== "admin") {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  // Only a role that holds "moderate" does any of this.
  if (!can(session, "moderate")) {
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
    case "pin":
    case "unpin": {
      const isPinned = action === "pin";
      const post = await audited(session, async (tx, record) => {
        // A post that is already pinned (or already is not) has not been changed.
        const before = await tx.post.findUnique({ where: { id }, select: { isPinned: true } });
        if (before && before.isPinned !== isPinned) {
          await record({ kind: isPinned ? "post_pinned" : "post_unpinned", postId: id });
        }
        return tx.post.update({ where: { id }, data: { isPinned }, omit: SIGNATURE });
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
      // A post in a mutual-aid section never has a status: an offer or a request between
      // neighbours is not an issue for anyone to acknowledge or fix.
      if ((await prisma.post.count({ where: { id, section: { mutualAid: true } } })) > 0) {
        return NextResponse.json({ error: "Posts in a mutual-aid section have no status" }, { status: 409 });
      }
      const { post, before } = await audited(session, async (tx, record) => {
        // Read first, so that a status set to what it already was is neither recorded nor
        // announced as a change.
        const before = await tx.post.findUnique({ where: { id }, select: { status: true } });
        if (before && before.status !== newStatus) {
          await record({ kind: "post_status_changed", postId: id, details: { from: { code: before.status ?? "none" }, to: { code: newStatus } } });
        }
        return { post: await tx.post.update({ where: { id }, data: { status: newStatus }, omit: SIGNATURE }), before };
      });
      if (before && before.status !== newStatus) {
        await afterResponse(() => notifyStatusChange(id, before.status, newStatus, session.email));
      }
      return NextResponse.json(post);
    }

    case "delete": {
      await audited(session, async (tx, record) => {
        // Before the post goes: the entry takes its building and its author from it.
        await record({ kind: "post_deleted", postId: id });
        await tx.post.delete({ where: { id } });
      });
      return NextResponse.json({ success: true });
    }

    default:
      return NextResponse.json(
        { error: "Unknown action. Valid actions: pin, unpin, status, delete" },
        { status: 400 },
      );
  }
}
