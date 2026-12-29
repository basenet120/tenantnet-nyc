import { randomBytes } from "crypto";
import type { Prisma } from "@/generated/prisma/client";
import { audited, roleValue } from "./audit-log";
import type { SessionData } from "./auth";
import { prisma } from "./db";
import { sendAdminInvite, sendMgmtRepInvite, sendRoleAddedEmail } from "./email";
import { BUILDING_ROLES, MANAGEMENT_REP, builtInRole, can, holdsAll, permissionsFor, roleStamp, type Permission, type Role } from "./permissions";
import { hashPassword } from "./passwords";
import { endMessages } from "./messages";
import { roleInEnglish } from "./role-wording";
import { MEMBERSHIP_ROLE, membersOf, type RoleChoice } from "./roles";

// Giving an admin account a role in a building, changing it and taking it away.
//
// 1. Whoever holds "assign_roles" in a building does this, for the accounts of that
//    building. No role on the management side can hold it.
// 2. Nobody gives a role that holds more than their own, and nobody changes or takes away
//    the role of an account that holds more than they do: mayGive(). One permission is
//    apart: a role that holds "board" is given, changed and taken away by a system admin
//    alone, who does not hold it. A board member cannot make another, and a tenant rep can
//    neither make one nor remove one. Each time is in the building's admin log. "messages"
//    is not a system admin's either, and it gives a role that holds it: the tenant rep's does.
// 3. Nobody changes their own role.
// 4. A building is never left with nobody who can give roles.
// 5. A system admin's account is given no role: what it may do is not a building's to give,
//    to add to or to take away.
// 6. Every one of these is recorded in the building's audit log, in one transaction with
//    the change. An entry names a role, never a person or an address.

type AdminSession = Extract<NonNullable<SessionData>, { type: "admin" }>;
type Db = Prisma.TransactionClient;

/** Every new role makes an account or sends an email to an address the caller chooses: ten an hour for one admin. */
export const INVITE_RATE_LIMIT = { limit: 10, windowMs: 60 * 60 * 1000 };

/**
 * Whether `session` may give `role`, or touch an account that has it: it gives roles, and
 * holds everything the role holds. "board" is held by no built-in role, so it goes by who
 * defines roles instead: a system admin, and nobody else, whatever they hold. A system admin
 * takes no part in messages, and still gives a building its tenant rep.
 */
export function mayGive(session: AdminSession, role: Pick<Role, "permissions">): boolean {
  if (role.permissions.includes("board") && !can(session, "define_roles")) return false;
  const notHeldByWhoGives: readonly Permission[] = can(session, "define_roles") ? ["board", "messages"] : [];
  return can(session, "assign_roles") && holdsAll(session, role.permissions.filter((permission) => !notHeldByWhoGives.includes(permission)));
}

// One at a time for each building: two requests cannot both take the last account that gives roles.
const oneAtATime = (tx: Db, buildingId: string) => tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`roles:${buildingId}`}))`;

const givesRoles = (role: Role) => can({ type: "admin", ...role }, "assign_roles");

/** Whether giving the member `membershipId` the role `next` (null: none) would leave the building with nobody who gives roles. */
async function leavesNobody(tx: Db, buildingId: string, membershipId: string, next: Role | null): Promise<boolean> {
  const members = await membersOf(buildingId, tx);
  const member = members.find((candidate) => candidate.id === membershipId);
  if (!member || !givesRoles(member.role) || (next && givesRoles(next))) return false;
  return !members.some((other) => other.id !== membershipId && givesRoles(other.role));
}

/** How the audit log and an email name the role a choice stands for. */
const stampOf = (choice: RoleChoice) => roleStamp(choice.role);

export type Given = { given: "invited"; temporaryPassword: string } | { given: "added" } | { refused: "member" | "system" };

/**
 * Gives the account with the address `email` a role in `buildingId`. An address with no
 * account gets one, with a temporary password that the caller emails. An address that has
 * an account keeps it, password and name included, and has one more building: there is
 * never a second account for the same address. Refused for an account that already has a
 * role in the building, and for a system admin's.
 *
 * The caller has checked that `session` may give this role (mayGive).
 */
export async function giveRole(session: AdminSession, buildingId: string, to: { email: string; name: string | null }, choice: RoleChoice): Promise<Given> {
  // Hashed whether or not it is needed: how long this takes does not say that the address has an account.
  const temporaryPassword = randomBytes(8).toString("hex");
  const passwordHash = await hashPassword(temporaryPassword);
  const held = { buildingId, builtIn: choice.builtIn, roleId: choice.roleId };
  // The role, not the person: the log names nobody.
  const details = { role: roleValue(stampOf(choice)) };

  try {
    return await audited(session, async (tx, record): Promise<Given> => {
      await oneAtATime(tx, buildingId);
      const account = await tx.admin.findUnique({
        where: { email: to.email },
        select: { id: true, isSystemAdmin: true, memberships: { where: { buildingId }, select: { id: true } } },
      });

      if (!account) {
        const invited = await tx.admin.create({
          data: { email: to.email, passwordHash, name: to.name, invitedBy: session.adminId, memberships: { create: held } },
          select: { id: true },
        });
        await record({ kind: "role_granted", buildingId, subjectId: invited.id, details });
        return { given: "invited", temporaryPassword };
      }
      if (account.isSystemAdmin) return { refused: "system" };
      if (account.memberships.length > 0) return { refused: "member" };

      await tx.adminMembership.create({ data: { adminId: account.id, ...held } });
      await record({ kind: "role_added", buildingId, subjectId: account.id, details });
      return { given: "added" };
    });
  } catch (error) {
    // Someone else was given the address, or the role, between the look above and the write.
    if ((error as { code?: string }).code === "P2002") return { refused: "member" };
    throw error;
  }
}

/**
 * The email that tells an account of the role it was given: a new account gets its
 * temporary password (a management rep the invitation it always got), an account that
 * existed is told of the building and no more. An email names the role and the building,
 * never the person who gave it.
 */
export async function announceRole(given: Given, email: string, buildingName: string, choice: RoleChoice): Promise<void> {
  if ("refused" in given) return;
  const role = roleInEnglish(stampOf(choice), choice.role.side);
  if (given.given === "added") await sendRoleAddedEmail(email, buildingName, role);
  else if (choice.builtIn === MANAGEMENT_REP) await sendMgmtRepInvite(email, buildingName, given.temporaryPassword);
  else await sendAdminInvite(email, buildingName, role, given.temporaryPassword);
}

export type Changed = { changed: true } | { refused: "not_found" | "own" | "above" | "last" };

/** Postgres cannot look up a NUL character: such an id names nothing. */
const names = (id: unknown): id is string => typeof id === "string" && Boolean(id) && !id.includes("\0");

/** The membership `id` of `buildingId`, as these functions need it, or null: one of another building is not found. */
async function memberOf(tx: Db, buildingId: string, id: string) {
  if (!names(id)) return null;
  const row = await tx.adminMembership.findFirst({
    where: { id, buildingId, admin: { isSystemAdmin: false } },
    select: { id: true, adminId: true, ...MEMBERSHIP_ROLE },
  });
  return row && { id: row.id, adminId: row.adminId, builtIn: row.builtIn, roleId: row.role?.id ?? null };
}

/**
 * Gives the member `id` of `buildingId` another role (`choice`), or takes its role away
 * (`choice` null). What it refuses: an account of another building ("not_found"), the
 * caller's own role ("own"), an account whose role holds more than the caller's, or a role
 * that does ("above"), and the last account that gives roles in the building ("last").
 */
export async function changeRoleOf(session: AdminSession, buildingId: string, id: string, choice: RoleChoice | null): Promise<Changed> {
  return audited(session, async (tx, record): Promise<Changed> => {
    await oneAtATime(tx, buildingId);
    const member = await memberOf(tx, buildingId, id);
    if (!member) return { refused: "not_found" };
    if (member.adminId === session.adminId) return { refused: "own" };

    const role = (await membersOf(buildingId, tx)).find((candidate) => candidate.id === id)?.role;
    if (!role || !mayGive(session, role) || (choice && !mayGive(session, choice.role))) return { refused: "above" };
    if (choice && member.builtIn === choice.builtIn && member.roleId === choice.roleId) return { changed: true };
    if (await leavesNobody(tx, buildingId, id, choice?.role ?? null)) return { refused: "last" };

    if (choice) {
      await tx.adminMembership.update({ where: { id }, data: { builtIn: choice.builtIn, roleId: choice.roleId } });
      if (!choice.role.permissions.includes("messages")) await endMessages(tx, { memberships: [id] });
      await record({ kind: "role_changed", buildingId, subjectId: member.adminId, details: { from: roleValue(roleStamp(role)), to: roleValue(stampOf(choice)) } });
    } else {
      // Before the row goes: its message account is found by it.
      await endMessages(tx, { memberships: [id] });
      await tx.adminMembership.delete({ where: { id } });
      // Out of the building at once: a session there has nothing to stand on, and is removed.
      await tx.session.deleteMany({ where: { adminId: member.adminId, buildingId } });
      await record({ kind: "role_removed", buildingId, subjectId: member.adminId, details: { role: roleValue(roleStamp(role)) } });
    }
    return { changed: true };
  });
}

/** A role as the page where roles are given shows it: `ref` is what a request names it by. */
type ShownRole = { ref: string; key: Role["key"]; name: string; side: Role["side"] };
const shownRole = (role: Role): ShownRole => ({ ref: role.key ?? role.id ?? "", key: role.key, name: role.name, side: role.side });

/**
 * Who has which role in `buildingId`, and the roles `session` may give there: the two
 * built-in roles of a building and the defined ones, each only if it holds no more than
 * the caller's own. The tenant side first.
 */
export async function membersAndRoles(session: AdminSession, buildingId: string) {
  const [members, defined] = await Promise.all([
    membersOf(buildingId),
    prisma.role.findMany({ orderBy: [{ name: "asc" }, { id: "asc" }], select: MEMBERSHIP_ROLE.role.select }),
  ]);
  const roles: Role[] = [
    ...BUILDING_ROLES.map(builtInRole),
    ...defined.map((role) => ({ key: null, id: role.id, name: role.name, side: role.side, permissions: permissionsFor(role.side).filter((permission) => role.permissions.includes(permission)) })),
  ];
  const bySide = (side: Role["side"]) => roles.filter((role) => role.side === side && role.key === null);
  return {
    members: members.map((member) => ({
      id: member.id,
      email: member.email,
      name: member.name,
      role: shownRole(member.role),
      you: member.adminId === session.adminId,
      mayChange: member.adminId !== session.adminId && mayGive(session, member.role),
    })),
    roles: [...roles.filter((role) => role.key !== null), ...bySide("tenant"), ...bySide("management")]
      .filter((role) => mayGive(session, role))
      .map((role) => ({ ...shownRole(role), permissions: [...role.permissions] })),
  };
}
