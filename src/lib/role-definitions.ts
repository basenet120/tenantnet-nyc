import { NextResponse } from "next/server";
import type { Prisma } from "@/generated/prisma/client";
import { audited } from "./audit-log";
import type { SessionData } from "./auth";
import { prisma } from "./db";
import { endMessages } from "./messages";
import { BUILT_IN_ROLES, builtInRole, isPermission, permissionsFor, roleNameProblem, type BuiltInRole, type Permission, type RoleSide } from "./permissions";
import { membersOf } from "./roles";

// The roles a system admin defines: creating one, changing what it holds, removing it.
// What a role may be at all is in ./permissions.ts; this file refuses everything else, and
// records each change in the audit log.
//
// 1. Only a system admin defines roles ("define_roles"): the routes ask for it.
// 2. A role is on the side it was defined on, for good. A role on the management side holds
//    what permissionsFor("management") lists and nothing else, whoever asks.
// 3. The three built-in roles are not rows and are not reached from here: nothing can
//    change or remove them, the system admin's own least of all.
// 4. A role somebody holds is not removed, and a change never leaves a building with
//    nobody who can give roles.

type AdminSession = Extract<NonNullable<SessionData>, { type: "admin" }>;

export type DefinedRole = { id: string; name: string; side: RoleSide; permissions: Permission[] };

const refuse = (error: string, status = 400) => ({ refusal: NextResponse.json({ error }, { status }) });

const isRecord = (body: unknown): body is Record<string, unknown> => body !== null && typeof body === "object" && !Array.isArray(body);
const isSide = (value: unknown): value is RoleSide => value === "tenant" || value === "management";

/**
 * The permissions a request names for a role on `side`, in the order of the list and each
 * once, or why they cannot be that role's. Text that is not a permission is refused, never
 * dropped: nothing is granted by something that was not understood.
 */
function readPermissions(named: unknown, side: RoleSide): Permission[] | { refusal: NextResponse } {
  if (!Array.isArray(named)) return refuse("Give the role's permissions as a list");
  const unknown = named.find((permission) => !isPermission(permission));
  if (unknown !== undefined) return refuse("That is not a permission a role can hold");

  const allowed = permissionsFor(side);
  const beyond = (named as Permission[]).filter((permission) => !allowed.includes(permission));
  if (beyond.length > 0) {
    // THE WALL, where a role is defined.
    return refuse(
      side === "management" && beyond.some((permission) => permissionsFor("tenant").includes(permission))
        ? `A role on the management side can hold only: ${allowed.join(", ")}. Nothing that reaches what tenants keep from management.`
        : "That permission is the system admin's alone: no role can be given it",
    );
  }
  return allowed.filter((permission) => named.includes(permission));
}

const SHOWN = { id: true, name: true, side: true, permissions: true } satisfies Prisma.RoleSelect;
const shown = (role: { id: string; name: string; side: RoleSide; permissions: string[] }): DefinedRole => ({
  id: role.id,
  name: role.name,
  side: role.side,
  permissions: permissionsFor(role.side).filter((permission) => role.permissions.includes(permission)),
});

type Db = Prisma.TransactionClient;

// One at a time: two requests cannot both take a name, or both pass the check below.
const oneAtATime = (tx: Db) => tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('role definitions'))`;

/** Whether a role other than `except` already has `name`, whatever the letter case. */
async function nameTaken(tx: Db, name: string, except?: string): Promise<boolean> {
  const others = await tx.role.findMany({ where: except ? { id: { not: except } } : {}, select: { name: true } });
  return others.some((other) => other.name.toLowerCase() === name.toLowerCase());
}

const permissionValue = (permission: Permission) => ({ code: `permission_${permission}` });

/** Defines a role from the body of a request. */
export async function defineRole(session: AdminSession, body: unknown): Promise<DefinedRole | { refusal: NextResponse }> {
  if (!isRecord(body)) return refuse("Invalid request");
  const problem = roleNameProblem(body.name);
  if (problem) return refuse(problem);
  const name = (body.name as string).trim();
  if (!isSide(body.side)) return refuse("A role is on the tenant side or on the management side");
  const permissions = readPermissions(body.permissions, body.side);
  if ("refusal" in permissions) return permissions;
  const side = body.side;

  return audited(session, async (tx, record) => {
    await oneAtATime(tx);
    if (await nameTaken(tx, name)) return refuse("Another role has that name", 409);

    const role = await tx.role.create({ data: { name, side, permissions }, select: SHOWN });
    // What a system admin does to a role belongs to no building. Nobody holds it yet.
    await record({ kind: "role_defined", buildingId: null, subjectId: role.id, details: { role: name, side: { code: `side_${side}` } } });
    for (const permission of permissions) {
      await record({ kind: "role_permission_added", buildingId: null, subjectId: role.id, details: { role: name, permission: permissionValue(permission) } });
    }
    return shown(role);
  });
}

/** Postgres cannot look up a NUL character: such an id names nothing. */
const names = (id: unknown): id is string => typeof id === "string" && Boolean(id) && !id.includes("\0");

/**
 * Changes a role's name, what it holds, or both, from the body of a request. Never its
 * side. Null when there is no such role: a built-in role is not one that can be changed.
 */
export async function changeRole(session: AdminSession, id: string, body: unknown): Promise<DefinedRole | { refusal: NextResponse } | null> {
  if (!isRecord(body)) return refuse("Invalid request");
  if (body.name === undefined && body.permissions === undefined && body.side === undefined) return refuse("Nothing to change");
  if (body.name !== undefined) {
    const problem = roleNameProblem(body.name);
    if (problem) return refuse(problem);
  }
  if (!names(id)) return null;

  return audited(session, async (tx, record) => {
    await oneAtATime(tx);
    const stored = await tx.role.findUnique({ where: { id }, select: SHOWN });
    if (!stored) return null;
    const role = shown(stored);

    // THE WALL: whoever holds the role would cross it with it.
    if (body.side !== undefined && body.side !== role.side) {
      return refuse("A role stays on the side it was defined on. Define another role instead.");
    }
    const name = body.name === undefined ? role.name : (body.name as string).trim();
    const permissions = body.permissions === undefined ? role.permissions : readPermissions(body.permissions, role.side);
    if ("refusal" in permissions) return permissions;
    if (name !== role.name && (await nameTaken(tx, name, id))) return refuse("Another role has that name", 409);

    const added = permissions.filter((permission) => !role.permissions.includes(permission));
    const removed = role.permissions.filter((permission) => !permissions.includes(permission));
    if (name === role.name && added.length === 0 && removed.length === 0) return role;

    // Every building where someone holds the role: what changes, changes there.
    const held = await tx.adminMembership.findMany({ where: { roleId: id }, select: { id: true, buildingId: true } });
    const buildings = [...new Set(held.map((membership) => membership.buildingId))].sort();

    if (removed.includes("assign_roles")) {
      const holders = new Set(held.map((membership) => membership.id));
      const stranded = [];
      for (const buildingId of buildings) {
        const others = (await membersOf(buildingId, tx)).filter((member) => !holders.has(member.id) && member.role.permissions.includes("assign_roles"));
        if (others.length === 0) stranded.push(buildingId);
      }
      if (stranded.length > 0) {
        return refuse(`That would leave ${stranded.length === 1 ? "a building" : `${stranded.length} buildings`} with nobody who can give roles. Give someone else there a role that can, first.`, 409);
      }
    }

    const changed = await tx.role.update({ where: { id }, data: { name, permissions }, select: SHOWN });
    if (removed.includes("messages")) await endMessages(tx, { memberships: held.map((membership) => membership.id) });
    // Recorded where no building is, as what a system admin did to the role, and in each
    // building where it is held: there it is a permission given to an admin, or taken away.
    for (const buildingId of [null, ...buildings]) {
      if (name !== role.name) await record({ kind: "role_renamed", buildingId, subjectId: id, details: { from: role.name, to: name } });
      for (const permission of added) {
        await record({ kind: "role_permission_added", buildingId, subjectId: id, details: { role: name, permission: permissionValue(permission) } });
      }
      for (const permission of removed) {
        await record({ kind: "role_permission_removed", buildingId, subjectId: id, details: { role: name, permission: permissionValue(permission) } });
      }
    }
    return shown(changed);
  });
}

/** Removes a role nobody holds. Null when there is no such role; a refusal while somebody holds it. */
export async function deleteRole(session: AdminSession, id: string): Promise<{ ok: true } | { refusal: NextResponse } | null> {
  if (!names(id)) return null;
  return audited(session, async (tx, record) => {
    await oneAtATime(tx);
    const role = await tx.role.findUnique({ where: { id }, select: { name: true, _count: { select: { memberships: true } } } });
    if (!role) return null;
    if (role._count.memberships > 0) {
      return refuse("This role is in use. Give the admins who hold it another role, or take it away from them, first.", 409);
    }
    await record({ kind: "role_deleted", buildingId: null, subjectId: id, details: { role: role.name } });
    await tx.role.delete({ where: { id } });
    return { ok: true as const };
  });
}

/**
 * Everything the page where roles are defined shows: the built-in roles, which cannot be
 * changed; the defined ones, with how many admins hold each and in how many buildings; and
 * what a role on each side may hold.
 */
export async function listRoles() {
  const roles = await prisma.role.findMany({
    orderBy: [{ name: "asc" }, { id: "asc" }],
    select: { ...SHOWN, memberships: { select: { buildingId: true } } },
  });
  return {
    builtIn: (Object.keys(BUILT_IN_ROLES) as BuiltInRole[]).map((key) => ({ key, side: builtInRole(key).side, permissions: [...builtInRole(key).permissions] })),
    roles: roles.map(({ memberships, ...role }) => ({ ...shown(role), admins: memberships.length, buildings: new Set(memberships.map((membership) => membership.buildingId)).size })),
    mayHold: { tenant: permissionsFor("tenant"), management: permissionsFor("management") },
  };
}
