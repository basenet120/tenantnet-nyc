import { NextRequest, NextResponse } from "next/server";
import { audited } from "@/lib/audit-log";
import { getSession, sessionBuildingId } from "@/lib/auth";
import { prisma } from "@/lib/db";

// A section is tenant-only when `tenantOnly` is true: sectionVisibilityWhere() in
// src/lib/post-filters.ts then hides it, and everything in it, from a management rep. Only
// the tenant side sets or clears the flag (a management rep is answered 403 here whatever
// it sends), and both are recorded in the audit log.

export async function PUT(request: NextRequest) {
  const session = await getSession();
  if (!session || session.type !== "admin") {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  // mgmt_rep cannot modify sections
  if (session.role === "mgmt_rep") {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const body = await request.json();
  const { id, name, description, hasIssueTracking, sortOrder, tenantOnly } = body;

  if (!id) {
    return NextResponse.json({ error: "id is required" }, { status: 400 });
  }

  // "true" as text, or 1, must not pass for a flag that decides who reads a section.
  if (tenantOnly !== undefined && typeof tenantOnly !== "boolean") {
    return NextResponse.json({ error: "tenantOnly must be true or false" }, { status: 400 });
  }

  const buildingId = sessionBuildingId(session);

  // Verify section belongs to building
  const existing = await prisma.section.findUnique({ where: { id } });
  if (!existing || (buildingId && existing.buildingId !== buildingId)) {
    return NextResponse.json({ error: "Section not found" }, { status: 404 });
  }

  const data: Record<string, unknown> = {};
  if (name !== undefined) data.name = name;
  if (description !== undefined) data.description = description;
  if (hasIssueTracking !== undefined) data.hasIssueTracking = hasIssueTracking;
  if (sortOrder !== undefined) data.sortOrder = sortOrder;
  if (tenantOnly !== undefined) data.tenantOnly = tenantOnly;

  // Opening a tenant-only section would show a management rep every post in it that is open
  // to the whole building. Tenants wrote those on the promise that management could not read
  // them, and that is not an admin's to take back: the section stays as it is, and nothing
  // else in this request is done either. Posts at the other levels are not counted: no
  // management rep sees them in any section.
  if (existing.tenantOnly && tenantOnly === false) {
    const written = await prisma.post.count({ where: { sectionId: id, visibility: "building" } });
    if (written > 0) {
      return NextResponse.json(
        { error: "This section holds posts that were written for tenants only, so it cannot be opened to management. Add a new section instead." },
        { status: 409 },
      );
    }
  }

  const section = await audited(session, async (tx, record) => {
    const section = await tx.section.update({ where: { id }, data });
    // Compared as stored, so a section saved as it was leaves no entry. The entry belongs
    // to the section's own building, whichever building a system admin has entered.
    if (section.name !== existing.name) {
      await record({ kind: "section_renamed", buildingId: section.buildingId, subjectId: id, details: { from: existing.name, to: section.name } });
    }
    if (
      section.description !== existing.description ||
      section.hasIssueTracking !== existing.hasIssueTracking ||
      section.sortOrder !== existing.sortOrder
    ) {
      await record({ kind: "section_updated", buildingId: section.buildingId, subjectId: id, details: { section: section.name } });
    }
    if (section.tenantOnly !== existing.tenantOnly) {
      await record({
        kind: section.tenantOnly ? "section_closed_to_management" : "section_opened_to_management",
        buildingId: section.buildingId,
        subjectId: id,
        details: { section: section.name },
      });
    }
    return section;
  });

  return NextResponse.json(section);
}

export async function POST(request: NextRequest) {
  const session = await getSession();
  if (!session || session.type !== "admin") {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  // mgmt_rep cannot create sections
  if (session.role === "mgmt_rep") {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const buildingId = sessionBuildingId(session);
  if (!buildingId) {
    return NextResponse.json({ error: "No building context" }, { status: 400 });
  }

  const body = await request.json();
  const { name, slug, description, hasIssueTracking, tenantOnly } = body;

  if (!name || !slug) {
    return NextResponse.json(
      { error: "name and slug are required" },
      { status: 400 },
    );
  }

  if (tenantOnly !== undefined && typeof tenantOnly !== "boolean") {
    return NextResponse.json({ error: "tenantOnly must be true or false" }, { status: 400 });
  }

  const maxResult = await prisma.section.aggregate({
    where: { buildingId },
    _max: { sortOrder: true },
  });
  const nextSortOrder = (maxResult._max.sortOrder ?? 0) + 1;

  const section = await audited(session, async (tx, record) => {
    const section = await tx.section.create({
      data: {
        name,
        slug,
        buildingId,
        description: description ?? "",
        hasIssueTracking: hasIssueTracking ?? false,
        tenantOnly: tenantOnly ?? false,
        sortOrder: nextSortOrder,
      },
    });
    await record({ kind: "section_created", buildingId, subjectId: section.id, details: { section: section.name } });
    // A section that starts out tenant-only was never seen by management: said in the log
    // as its own entry, like every later change of the flag.
    if (section.tenantOnly) {
      await record({ kind: "section_closed_to_management", buildingId, subjectId: section.id, details: { section: section.name } });
    }
    return section;
  });

  return NextResponse.json(section, { status: 201 });
}
