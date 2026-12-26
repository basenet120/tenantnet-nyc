import { NextRequest, NextResponse } from "next/server";
import { audited } from "@/lib/audit-log";
import { getSession, sessionBuildingId } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { can } from "@/lib/permissions";

// A section is tenant-only when `tenantOnly` is true: sectionVisibilityWhere() in
// src/lib/post-filters.ts then hides it, and everything in it, from the management side.
// Only a role that holds "manage_sections" sets or clears the flag, which no role on the
// management side can (a management rep is answered 403 here whatever it sends), and both
// are recorded in the audit log.
//
// A section is a mutual-aid section when `mutualAid` is true: its posts never get a status
// (postColumns() in src/lib/post-input.ts) and it is shown in its own colours. Such a
// section is always tenant-only and never tracks issues. The database refuses anything else
// (CHECK "sections_mutual_aid_kind"); these routes refuse it first, and say why.

const MUTUAL_AID_KIND = "A mutual-aid section is always tenant-only and never tracks issues.";

// What a request may hold. Postgres cannot store a NUL character in text, or look one up.
const isText = (value: unknown): value is string => typeof value === "string" && !value.includes("\0");
const fields = (body: unknown): Record<string, unknown> => (body !== null && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : {});

export async function PUT(request: NextRequest) {
  const session = await getSession();
  if (!session || session.type !== "admin") {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  // Only a role that holds "manage_sections" changes one.
  if (!can(session, "manage_sections")) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const { id, name, description, hasIssueTracking, sortOrder, tenantOnly, mutualAid } = fields(await request.json().catch(() => null));

  if (!isText(id) || !id) {
    return NextResponse.json({ error: "id is required" }, { status: 400 });
  }
  if (name !== undefined && (!isText(name) || !name.trim())) {
    return NextResponse.json({ error: "name must be text" }, { status: 400 });
  }
  if (description !== undefined && description !== null && !isText(description)) {
    return NextResponse.json({ error: "description must be text" }, { status: 400 });
  }
  if (hasIssueTracking !== undefined && typeof hasIssueTracking !== "boolean") {
    return NextResponse.json({ error: "hasIssueTracking must be true or false" }, { status: 400 });
  }
  // The column is a 32-bit integer.
  if (sortOrder !== undefined && (!Number.isInteger(sortOrder) || Math.abs(sortOrder as number) > 2 ** 31 - 1)) {
    return NextResponse.json({ error: "sortOrder must be a whole number" }, { status: 400 });
  }

  // "true" as text, or 1, must not pass for a flag that decides who reads a section.
  if (tenantOnly !== undefined && typeof tenantOnly !== "boolean") {
    return NextResponse.json({ error: "tenantOnly must be true or false" }, { status: 400 });
  }
  if (mutualAid !== undefined && typeof mutualAid !== "boolean") {
    return NextResponse.json({ error: "mutualAid must be true or false" }, { status: 400 });
  }

  const buildingId = sessionBuildingId(session);

  // Verify section belongs to building
  const existing = await prisma.section.findUnique({ where: { id } });
  if (!existing || (buildingId && existing.buildingId !== buildingId)) {
    return NextResponse.json({ error: "Section not found" }, { status: 404 });
  }

  const data: Record<string, unknown> = {};
  if (name !== undefined) data.name = name;
  if (description !== undefined) data.description = description ?? "";
  if (hasIssueTracking !== undefined) data.hasIssueTracking = hasIssueTracking;
  if (sortOrder !== undefined) data.sortOrder = sortOrder;
  if (tenantOnly !== undefined) data.tenantOnly = tenantOnly;
  if (mutualAid !== undefined) data.mutualAid = mutualAid;
  // Making a section a mutual-aid one closes it to management, in the same request.
  if (mutualAid === true) data.tenantOnly = true;

  // What the section would be once this request is done. A section cannot be a mutual-aid
  // one and track issues, or be open to management: refused, never settled by guessing
  // which of the two was meant. 400 when the request itself asks for both, 409 when it
  // asks for one and the section, as stored, is the other.
  const wouldBeMutualAid = mutualAid ?? existing.mutualAid;
  if (wouldBeMutualAid) {
    const tracksIssues = hasIssueTracking ?? existing.hasIssueTracking;
    const openToManagement = tenantOnly === false;
    if (tracksIssues || openToManagement) {
      const askedForBoth = mutualAid === true && (hasIssueTracking !== undefined || openToManagement);
      return NextResponse.json({ error: MUTUAL_AID_KIND }, { status: askedForBoth ? 400 : 409 });
    }
  }

  // A post keeps the status it was given when issue tracking is switched off. A mutual-aid
  // section holds no post with a status, and nobody's status is removed to make it one.
  if (wouldBeMutualAid && !existing.mutualAid) {
    const withStatus = await prisma.post.count({ where: { sectionId: id, status: { not: null } } });
    if (withStatus > 0) {
      return NextResponse.json(
        { error: "This section holds posts that have a status, so it cannot be a mutual-aid section. Add a new section instead." },
        { status: 409 },
      );
    }
  }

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
    if (section.mutualAid !== existing.mutualAid) {
      await record({
        kind: section.mutualAid ? "section_made_mutual_aid" : "section_mutual_aid_ended",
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

  // Only a role that holds "manage_sections" adds one.
  if (!can(session, "manage_sections")) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const buildingId = sessionBuildingId(session);
  if (!buildingId) {
    return NextResponse.json({ error: "No building context" }, { status: 400 });
  }

  const { name, slug, description, hasIssueTracking, tenantOnly, mutualAid } = fields(await request.json().catch(() => null));

  if (!isText(name) || !name.trim() || !isText(slug) || !slug) {
    return NextResponse.json(
      { error: "name and slug are required" },
      { status: 400 },
    );
  }
  if (description !== undefined && description !== null && !isText(description)) {
    return NextResponse.json({ error: "description must be text" }, { status: 400 });
  }
  if (hasIssueTracking !== undefined && typeof hasIssueTracking !== "boolean") {
    return NextResponse.json({ error: "hasIssueTracking must be true or false" }, { status: 400 });
  }

  if (tenantOnly !== undefined && typeof tenantOnly !== "boolean") {
    return NextResponse.json({ error: "tenantOnly must be true or false" }, { status: 400 });
  }
  if (mutualAid !== undefined && typeof mutualAid !== "boolean") {
    return NextResponse.json({ error: "mutualAid must be true or false" }, { status: 400 });
  }
  if (mutualAid === true && (hasIssueTracking || tenantOnly === false)) {
    return NextResponse.json({ error: MUTUAL_AID_KIND }, { status: 400 });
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
        // A mutual-aid section starts out tenant-only: it is never anything else.
        tenantOnly: mutualAid === true ? true : (tenantOnly ?? false),
        mutualAid: mutualAid ?? false,
        sortOrder: nextSortOrder,
      },
    });
    await record({ kind: "section_created", buildingId, subjectId: section.id, details: { section: section.name } });
    // A section that starts out tenant-only was never seen by management: said in the log
    // as its own entry, like every later change of the flag.
    if (section.tenantOnly) {
      await record({ kind: "section_closed_to_management", buildingId, subjectId: section.id, details: { section: section.name } });
    }
    if (section.mutualAid) {
      await record({ kind: "section_made_mutual_aid", buildingId, subjectId: section.id, details: { section: section.name } });
    }
    return section;
  });

  return NextResponse.json(section, { status: 201 });
}
