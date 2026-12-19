import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { audited } from "@/lib/audit-log";
import { getSession } from "@/lib/auth";
import { postVisibilityWhere } from "@/lib/post-filters";

export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await getSession();
  if (!session || session.type !== "admin") {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  // mgmt_rep cannot delete comments
  if (session.role === "mgmt_rep") {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const { id } = await params;

  // A comment is as visible as its post: one on a post this admin may not see is not found.
  const comment = await prisma.comment.findFirst({
    where: { id, post: postVisibilityWhere(session) },
    select: { postId: true, unit: { select: { label: true } }, admin: { select: { role: true } } },
  });
  if (!comment) {
    return NextResponse.json({ error: "Comment not found" }, { status: 404 });
  }

  await audited(session, async (tx, record) => {
    // The entry is about the comment's post: whoever may open the post is told whose comment went.
    const commenter = comment.unit ? { unit: comment.unit.label } : { code: comment.admin?.role ?? "unknown" };
    await record({ kind: "comment_deleted", postId: comment.postId, subjectId: id, details: { commenter } });
    await tx.comment.delete({ where: { id } });
  });

  return NextResponse.json({ success: true });
}
