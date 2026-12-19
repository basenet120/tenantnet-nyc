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

  // mgmt_rep cannot modify posts
  if (session.role === "mgmt_rep") {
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

  // Read first, so that a status set to what it already was is not announced as a change.
  const before = data.status ? await prisma.post.findUnique({ where: { id }, select: { status: true } }) : null;

  const post = await prisma.post.update({
    where: { id },
    data,
  });

  const newStatus = data.status;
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

  // mgmt_rep cannot delete posts
  if (session.role === "mgmt_rep") {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const { id } = await params;

  if (!(await canViewPost(session, id))) {
    return NextResponse.json({ error: "Post not found" }, { status: 404 });
  }

  await prisma.post.delete({ where: { id } });

  return NextResponse.json({ success: true });
}
