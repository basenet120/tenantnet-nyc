import { randomBytes } from "node:crypto";
import type { AdminRole, Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";

// Rows with sensible defaults. Every call gets its own number, so labels, slugs and
// emails never collide unless a test asks for a specific value.
let sequence = 0;

export function createBuilding(overrides: Partial<Prisma.BuildingUncheckedCreateInput> = {}) {
  const n = ++sequence;
  return prisma.building.create({
    data: {
      name: `Building ${n}`,
      address: `${n} Test Street`,
      borough: "manhattan",
      zip: "10027",
      floors: 5,
      totalUnits: 10,
      ...overrides,
    },
  });
}

/** A unit whose tenant has already registered, which is what most tests need. */
export function createUnit(buildingId: string, overrides: Partial<Prisma.UnitUncheckedCreateInput> = {}) {
  const n = ++sequence;
  return prisma.unit.create({
    data: {
      buildingId,
      floor: n,
      letter: "A",
      label: `${n}A`,
      qrToken: randomBytes(16).toString("hex"),
      isRegistered: true,
      ...overrides,
    },
  });
}

/** `buildingId` is null for a system admin. The password hash matches no password. */
export function createAdmin(
  role: AdminRole,
  buildingId: string | null,
  overrides: Partial<Prisma.AdminUncheckedCreateInput> = {},
) {
  const n = ++sequence;
  return prisma.admin.create({
    data: {
      email: `${role}-${n}@example.test`,
      passwordHash: "not-a-hash",
      role,
      buildingId,
      ...overrides,
    },
  });
}

export function createSection(buildingId: string, overrides: Partial<Prisma.SectionUncheckedCreateInput> = {}) {
  const n = ++sequence;
  return prisma.section.create({
    data: {
      buildingId,
      name: `Section ${n}`,
      slug: `section-${n}`,
      ...overrides,
    },
  });
}

/**
 * A post in `section`, open to the whole building. Pass `unitId` or `adminId` for the author,
 * and `visibility` for another level: "admin_only" (what "private" was until December 2026),
 * "draft", or "units" with `recipients: { create: [{ unitId }] }`.
 */
export function createPost(
  section: { id: string; buildingId: string },
  overrides: Partial<Prisma.PostUncheckedCreateInput> = {},
) {
  const n = ++sequence;
  return prisma.post.create({
    data: {
      buildingId: section.buildingId,
      sectionId: section.id,
      title: `Post ${n}`,
      body: `Body of post ${n}`,
      ...overrides,
    },
  });
}

/** A comment on `postId`. Pass `unitId` or `adminId` for the author. */
export function createComment(postId: string, overrides: Partial<Prisma.CommentUncheckedCreateInput> = {}) {
  const n = ++sequence;
  return prisma.comment.create({
    data: {
      postId,
      body: `Comment ${n}`,
      ...overrides,
    },
  });
}
