import { randomBytes } from "node:crypto";
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { SYSTEM_ADMIN, isBuildingRole, permissionsFor, resolveRole, type BuiltInRole, type Permission, type RoleSide } from "@/lib/permissions";
import { MEMBERSHIP_ROLE } from "@/lib/roles";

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

/** The email settings an admin has in a building. They are the membership's, and are given with the rest of the admin. */
type EmailSettings = Pick<Prisma.AdminMembershipUncheckedCreateInput, "autoForwardPosts" | "autoForwardSections" | "notifyDigest">;

/**
 * An admin account with one of the three built-in roles: a system admin, which belongs to no
 * building (`buildingId` null), or a tenant rep or a management rep of `buildingId`. A tenant
 * rep or a management rep with `buildingId` null is one whose building is gone: an account
 * with no role anywhere. The password hash matches no password.
 *
 * What it returns is the account, with `role` and `buildingId` beside it for the test to read.
 */
export async function createAdmin(
  role: BuiltInRole,
  buildingId: string | null,
  overrides: Partial<Prisma.AdminUncheckedCreateInput> & EmailSettings = {},
) {
  const n = ++sequence;
  const { autoForwardPosts, autoForwardSections, notifyDigest, ...account } = overrides;
  const admin = await prisma.admin.create({
    data: {
      email: `${role}-${n}@example.test`,
      passwordHash: "not-a-hash",
      isSystemAdmin: !isBuildingRole(role),
      ...account,
    },
  });
  if (isBuildingRole(role) && buildingId) {
    // The account has had its role since it was created.
    await prisma.adminMembership.create({
      data: { adminId: admin.id, buildingId, builtIn: role, autoForwardPosts, autoForwardSections, notifyDigest, createdAt: account.createdAt },
    });
  }
  return { ...admin, role, buildingId };
}

/** A role a system admin defined. On the tenant side, with every permission that side may hold, unless the test says otherwise. */
export function createRole(overrides: { name?: string; side?: RoleSide; permissions?: readonly Permission[] } = {}) {
  const n = ++sequence;
  const side = overrides.side ?? "tenant";
  return prisma.role.create({
    data: { name: overrides.name ?? `Role ${n}`, side, permissions: [...(overrides.permissions ?? permissionsFor(side))] },
  });
}

/**
 * Gives `admin` a role in `buildingId` besides whatever it has elsewhere: a built-in role
 * by its key, or a defined role from createRole(). Returns the account as it is in that
 * building, to sign in with: `signInAsAdmin(await giveRole(admin, building.id, role))`.
 */
export async function giveRole<Admin extends { id: string }>(admin: Admin, buildingId: string, role: "tenant_rep" | "mgmt_rep" | { id: string }, settings: EmailSettings = {}) {
  const which = typeof role === "string" ? { builtIn: role } : { roleId: role.id };
  await prisma.adminMembership.create({ data: { adminId: admin.id, buildingId, ...which, ...settings } });
  return { ...admin, buildingId };
}

/** An admin account that has a defined role in `buildingId`, and no other. */
export async function createAdminWithRole(role: { id: string }, buildingId: string, overrides: Partial<Prisma.AdminUncheckedCreateInput> = {}) {
  const n = ++sequence;
  const admin = await prisma.admin.create({ data: { email: `admin-${n}@example.test`, passwordHash: "not-a-hash", ...overrides } });
  return giveRole(admin, buildingId, role);
}

/** What an admin's post or comment is signed with: the role its author has in the building now, as the routes sign it when it is written. */
async function signatureOf(adminId: string, buildingId: string) {
  const admin = await prisma.admin.findUnique({ where: { id: adminId }, select: { isSystemAdmin: true, memberships: { where: { buildingId }, select: MEMBERSHIP_ROLE } } });
  if (!admin) return {};
  const role = admin.isSystemAdmin ? SYSTEM_ADMIN : resolveRole(admin.memberships[0]);
  return { authorRole: role.key ?? role.name, authorSide: role.side };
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
export async function createPost(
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
      // An admin's post is signed with its author's role, as POST /api/posts signs one.
      ...(overrides.adminId ? await signatureOf(overrides.adminId, overrides.buildingId ?? section.buildingId) : {}),
      ...overrides,
    },
  });
}

/** A comment on `postId`. Pass `unitId` or `adminId` for the author. */
export async function createComment(postId: string, overrides: Partial<Prisma.CommentUncheckedCreateInput> = {}) {
  const n = ++sequence;
  const post = overrides.adminId ? await prisma.post.findUnique({ where: { id: postId }, select: { buildingId: true } }) : null;
  return prisma.comment.create({
    data: {
      postId,
      body: `Comment ${n}`,
      // An admin's comment is signed with its author's role, as POST /api/comments signs one.
      ...(overrides.adminId && post ? await signatureOf(overrides.adminId, post.buildingId) : {}),
      ...overrides,
    },
  });
}
