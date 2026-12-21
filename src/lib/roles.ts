import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "./db";
import { NO_ROLE, can, isBuildingRole, resolveRole, type BuildingRole, type Permission, type Role, type RoleSide } from "./permissions";

// Roles as the database holds them: which role an admin account has in which building.
// What a role is, and what it may do, is in ./permissions.ts; nothing here decides that.

/** What is read of a membership to know which building it is for and the role it stands for. */
export const MEMBERSHIP_ROLE = {
  buildingId: true,
  builtIn: true,
  role: { select: { id: true, name: true, side: true, permissions: true } },
} satisfies Prisma.AdminMembershipSelect;

/**
 * What a post or a comment an admin writes is signed with: the role it has in the building
 * it is in, and the side of that role. A role can be changed or taken away afterwards, and
 * what was written goes on saying who wrote it. Spread into the row that is created.
 */
export function signature(session: { role: string; side: RoleSide }) {
  return { authorRole: session.role, authorSide: session.side };
}

type Db = Prisma.TransactionClient;

/** One admin account's role in a building, with the address its email goes to. */
export type Member = { id: string; adminId: string; email: string; name: string | null; createdAt: Date; role: Role };

/** Every admin account that has a role in `buildingId`, the one that has had it longest first. */
export async function membersOf(buildingId: string, db: Db = prisma): Promise<Member[]> {
  // Prisma drops an undefined filter, which would make this every building's members.
  if (typeof buildingId !== "string" || !buildingId) return [];
  const rows = await db.adminMembership.findMany({
    where: { buildingId, admin: { isSystemAdmin: false } },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { id: true, adminId: true, createdAt: true, ...MEMBERSHIP_ROLE, admin: { select: { email: true, name: true } } },
  });
  return rows.map((row) => ({ id: row.id, adminId: row.adminId, email: row.admin.email, name: row.admin.name, createdAt: row.createdAt, role: resolveRole(row) }));
}

/** The members of `buildingId` whose role there holds `permission`. */
export async function membersWho(buildingId: string, permission: Permission, db: Db = prisma): Promise<Member[]> {
  return (await membersOf(buildingId, db)).filter((member) => can({ type: "admin", ...member.role }, permission));
}

/**
 * The membership an admin's session stands on: its own, in the building it is in. Null for
 * a system admin, who has none in any building, whichever it has entered.
 */
export async function ownMembership(session: { adminId: string; buildingId: string | null }, db: Db = prisma) {
  // Prisma drops an undefined filter: without both ids there is no membership to name.
  if (!session.adminId || !session.buildingId) return null;
  return db.adminMembership.findFirst({
    where: { adminId: session.adminId, buildingId: session.buildingId, admin: { isSystemAdmin: false } },
    select: { id: true, buildingId: true, autoForwardPosts: true, autoForwardSections: true, notifyDigest: true },
  });
}

/** A role as a membership stores it: one of the two built-in roles of a building, or a defined role. */
export type RoleChoice = { builtIn: BuildingRole; roleId: null; role: Role } | { builtIn: null; roleId: string; role: Role };

/**
 * The role a request names: the key of a built-in role of a building, or the id of a role
 * a system admin defined. Null for anything else: the system admin's own role is not one
 * that can be given, and neither is text that names no role.
 */
export async function chosenRole(named: unknown, db: Db = prisma): Promise<RoleChoice | null> {
  // Postgres cannot look up a NUL character.
  if (typeof named !== "string" || !named || named.includes("\0")) return null;
  if (isBuildingRole(named)) return { builtIn: named, roleId: null, role: resolveRole({ builtIn: named, role: null }) };
  const stored = await db.role.findUnique({ where: { id: named }, select: MEMBERSHIP_ROLE.role.select });
  if (!stored) return null;
  const role = resolveRole({ builtIn: null, role: stored });
  return role === NO_ROLE ? null : { builtIn: null, roleId: stored.id, role };
}
