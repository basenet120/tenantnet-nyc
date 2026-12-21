import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { sectionVisibilityWhere } from "@/lib/post-filters";
import { ownMembership } from "@/lib/roles";

/**
 * An admin's own email settings in the building it is in: whether new posts are forwarded,
 * from which sections (none chosen means all of them), and whether the weekly digest is
 * sent. They are the membership's: an account with a role in two buildings has them twice.
 *
 * The caller is the only admin this can change: nothing in the body says whose settings
 * these are. Any role may turn them on. What is then sent is decided when it is sent, by
 * the post visibility rule: a management rep is forwarded public posts and nothing else.
 */
export async function PATCH(request: Request) {
  const session = await getSession();
  if (!session || session.type !== "admin") {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  // Forwarding and the digest cover a building an admin has a role in: the one it is in
  // now. A system admin has a role in none, whichever it has entered, and is sent nothing,
  // so it is not offered a switch that would do nothing.
  const membership = await ownMembership(session);
  if (!membership) {
    return NextResponse.json({ error: "This account belongs to no building, so there is nothing to send it" }, { status: 400 });
  }

  const body = await request.json().catch(() => null);
  const { autoForwardPosts, autoForwardSections, notifyDigest } = (body ?? {}) as Record<string, unknown>;

  const data: { autoForwardPosts?: boolean; autoForwardSections?: string[]; notifyDigest?: boolean } = {};

  if (autoForwardPosts !== undefined) {
    if (typeof autoForwardPosts !== "boolean") {
      return NextResponse.json({ error: "autoForwardPosts must be true or false" }, { status: 400 });
    }
    data.autoForwardPosts = autoForwardPosts;
  }

  if (notifyDigest !== undefined) {
    if (typeof notifyDigest !== "boolean") {
      return NextResponse.json({ error: "notifyDigest must be true or false" }, { status: 400 });
    }
    data.notifyDigest = notifyDigest;
  }

  if (autoForwardSections !== undefined) {
    if (!Array.isArray(autoForwardSections) || autoForwardSections.some((id) => typeof id !== "string" || id.includes("\0"))) {
      return NextResponse.json({ error: "autoForwardSections must be a list of section ids" }, { status: 400 });
    }
    const ids = [...new Set(autoForwardSections as string[])];
    // Through the rule for sections: a section this admin is not shown is answered like one
    // that does not exist.
    const found = await prisma.section.count({ where: { AND: [{ id: { in: ids } }, sectionVisibilityWhere(session)] } });
    if (found !== ids.length) {
      return NextResponse.json({ error: "Section not found" }, { status: 400 });
    }
    data.autoForwardSections = ids;
  }

  if (Object.keys(data).length === 0) {
    return NextResponse.json({ error: "No valid fields to update" }, { status: 400 });
  }

  const saved = await prisma.adminMembership.update({
    where: { id: membership.id },
    data,
    select: { autoForwardPosts: true, autoForwardSections: true, notifyDigest: true },
  });

  return NextResponse.json(saved);
}
