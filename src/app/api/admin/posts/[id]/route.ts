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

  // Only a role that holds "moderate" pins a post or sets its status.
  if (!can(session, "moderate")) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const { id } = await params;

  // A post this admin may not see (another building's, for one) is not found.
  if (!(await canViewPost(session, id))) {
    return NextResponse.json({ error: "Post not found" }, { status: 404 });
  }

  const body = await request.json().catch(() => null);
  const { isPinned, status } = (body ?? {}) as {
    isPinned?: boolean;
    status?: PostStatus;
  };

  const data: { isPinned?: boolean; status?: PostStatus } = {};
  if (typeof isPinned === "boolean") data.isPinned = isPinned;
  if (status && Object.values(PostStatus).includes(status)) data.status = status;

  if (Object.keys(data).length === 0) {
    return NextResponse.json(
      { error: "No valid fields to update" },
      { status: 400 },
    );
  }

  const newStatus = data.status;

  // A post in a mutual-aid section never has a status: an offer or a request between
  // neighbours is not an issue for anyone to acknowledge or fix.
  if (newStatus && (await prisma.post.count({ where: { id, section: { mutualAid: true } } })) > 0) {
    return NextResponse.json({ error: "Posts in a mutual-aid section have no status" }, { status: 409 });
  }

  const { post, before } = await audited(session, async (tx, record) => {
    // Read first, so that a pin or a status set to what it already was is neither recorded
    // nor announced as a change.
    const before = await tx.post.findUnique({ where: { id }, select: { status: true, isPinned: true } });
    if (before && data.isPinned !== undefined && before.isPinned !== data.isPinned) {
      await record({ kind: data.isPinned ? "post_pinned" : "post_unpinned", postId: id });
    }
    if (before && newStatus && before.status !== newStatus) {
      await record({ kind: "post_status_changed", postId: id, details: { from: { code: before.status ?? "none" }, to: { code: newStatus } } });
    }
    return { post: await tx.post.update({ where: { id }, data, omit: SIGNATURE }), before };
  });

  if (before && newStatus && before.status !== newStatus) {
    await afterResponse(() => notifyStatusChange(id, before.status, newStatus, session.email));
  }

  return NextResponse.json(post);
}

export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await getSession();
  if (!session || session.type !== "admin") {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  // Only a role that holds "moderate" deletes a post.
  if (!can(session, "moderate")) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const { id } = await params;

  if (!(await canViewPost(session, id))) {
    return NextResponse.json({ error: "Post not found" }, { status: 404 });
  }

  await audited(session, async (tx, record) => {
    // Before the post goes: the entry takes its building and its author from it.
    await record({ kind: "post_deleted", postId: id });
    await tx.post.delete({ where: { id } });
  });

  return NextResponse.json({ success: true });
}
