import { cookies } from "next/headers";
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "./db";
import { COOKIE_NAME, SESSION_DURATION_DAYS } from "./constants";
import { SYSTEM_ADMIN, can, resolveRole, roleStamp, type Permission, type Role, type RoleSide } from "./permissions";
import { MEMBERSHIP_ROLE } from "./roles";
import { createHash, randomBytes } from "crypto";

export type SessionData =
  /**
   * `since` is the moment the unit's present door code was issued (units.qr_token_created_at),
   * which is when the account that is signed in began: rotating the code ends an account and
   * the next household starts a new one. What only a unit's account may read (its posts
   * below the building level, the posts that name it, its sent reports, its vault) is its
   * own from that moment on: the rules in post-filters.ts, reports.ts, audit-log.ts and
   * vault.ts read it from here.
   */
  | { type: "unit"; unitId: string; unitLabel: string; buildingId: string; isRegistered: boolean; since: Date }
  /**
   * An admin account, in the building it is acting in. What it may do there is the role it
   * has in that building, read from the database for this request: a role that was changed
   * or taken away a moment ago is already not this one. `side` and `permissions` are what
   * the rules ask about (can() and onTenantSide() in permissions.ts), so a session is a
   * viewer as it is. `role` says which role it is, for a page or a record to name, as
   * roleStamp() writes one: the key of a built-in role, or the name of a defined one.
   * Nothing is decided by it. `buildingId` is null only for a system admin that has
   * entered no building: every other admin has a session only in a building it has a role in.
   */
  | { type: "admin"; adminId: string; email: string; role: string; buildingId: string | null; name: string | null; side: RoleSide; permissions: readonly Permission[] }
  | null;

/**
 * What the sessions table keeps of a session's token: its SHA-256. The token itself is in the
 * browser's cookie and nowhere else, so a row that somebody reads signs nobody in. Whatever
 * looks a session up by the cookie asks for this.
 */
export const sessionTokenHash = (token: string) => createHash("sha256").update(token).digest("hex");

/** The session row that the request's cookie names, unless it has expired. */
async function currentSessionRow() {
  const cookieStore = await cookies();
  const sessionToken = cookieStore.get(COOKIE_NAME)?.value;
  if (!sessionToken) return null;

  const session = await prisma.session.findUnique({
    where: { tokenHash: sessionTokenHash(sessionToken) },
    include: {
      unit: { select: { id: true, label: true, buildingId: true, isRegistered: true, qrTokenCreatedAt: true } },
      admin: { select: { id: true, email: true, name: true, isSystemAdmin: true } },
    },
  });

  if (!session || session.expiresAt < new Date()) return null;
  return session;
}

export async function getSession(): Promise<SessionData> {
  const session = await currentSessionRow();
  if (!session) return null;

  if (session.unit) {
    // Scanning a door code starts a session before anyone has registered. That session can
    // register (see getRegisteringUnit) and nothing else: to every page and every other
    // route, a unit has no session until it has an account. So isRegistered is true below.
    if (!session.unit.isRegistered) return null;
    return {
      type: "unit",
      unitId: session.unit.id,
      unitLabel: session.unit.label,
      buildingId: session.unit.buildingId,
      isRegistered: session.unit.isRegistered,
      since: session.unit.qrTokenCreatedAt,
    };
  }
  if (session.admin) {
    const { admin } = session;
    const as = (role: Role, buildingId: string | null) => ({
      type: "admin" as const,
      adminId: admin.id,
      email: admin.email,
      role: roleStamp(role),
      buildingId,
      name: admin.name,
      side: role.side,
      permissions: role.permissions,
    });
    // A system admin belongs to no building and holds the built-in role, which is in the
    // code and not in a row that could be edited away. The building is the one it entered.
    if (admin.isSystemAdmin) return as(SYSTEM_ADMIN, session.buildingId ?? null);
    // Any other admin acts in the building its session is in, with the role it has there
    // now. Without a role there it has no session: the role was taken away, the building
    // was deleted, or the session names no building. Code that scopes by building must
    // never read a missing building as "every building", so there is no session to read.
    // Only the role it has in this building is read: what it is in another one is not part
    // of this request.
    const membership = session.buildingId
      ? await prisma.adminMembership.findUnique({ where: { adminId_buildingId: { adminId: admin.id, buildingId: session.buildingId } }, select: MEMBERSHIP_ROLE })
      : null;
    if (!membership) return null;
    return as(resolveRole(membership), membership.buildingId);
  }
  return null;
}

/**
 * Where an admin account's new session starts, and as what: the building it has had a role
 * in the longest, with the role it has there. A system admin starts in no building, with
 * its own role. Null for an account that has a role nowhere: it gets no session at all.
 */
export async function adminHome(adminId: string): Promise<{ buildingId: string | null; role: Role } | null> {
  const admin = await prisma.admin.findUnique({
    where: { id: adminId },
    select: { isSystemAdmin: true, memberships: { orderBy: [{ createdAt: "asc" }, { id: "asc" }], take: 1, select: MEMBERSHIP_ROLE } },
  });
  if (!admin) return null;
  if (admin.isSystemAdmin) return { buildingId: null, role: SYSTEM_ADMIN };
  const [first] = admin.memberships;
  return first ? { buildingId: first.buildingId, role: resolveRole(first) } : null;
}

/**
 * When the account begins that a unit's new door code starts: the `since` of whoever
 * registers the unit next. It is now, and in any case later than everything the account
 * before it could alone read, and later than that account's own start.
 *
 * The rules compare a row's date with `since`, and a row is dated by the server that wrote
 * it, to the millisecond. So "now" alone would not do: a row written in this millisecond,
 * or by a server whose clock runs ahead, would be dated at or after it, and the last
 * household's post would be the next one's. Whatever is in the database when a door code
 * is rotated is therefore older than the new account, by construction.
 *
 * A later kind of row that a rule gives a unit "since" its door code was issued is added
 * here. (The vault and the messages need no line: a document, and an account that writes
 * messages, is tied to the date itself, which changes.)
 */
export async function nextAccountStart(tx: Prisma.TransactionClient, unitId: string): Promise<Date> {
  const { qrTokenCreatedAt } = await tx.unit.findUniqueOrThrow({ where: { id: unitId }, select: { qrTokenCreatedAt: true } });
  const newest = { _max: { createdAt: true } } as const;
  const left = [
    // Its own posts, and the posts other units shared with it.
    await tx.post.aggregate({ where: { OR: [{ unitId }, { recipients: { some: { unitId } } }] }, ...newest }),
    await tx.report.aggregate({ where: { unitId }, ...newest }),
    // What the admin log holds about it, with details for "the unit concerned".
    await tx.auditLogEntry.aggregate({ where: { unitId }, ...newest }),
  ];
  const before = [qrTokenCreatedAt, ...left.map((rows) => rows._max.createdAt)].map((date) => date?.getTime() ?? 0);
  return new Date(Math.max(Date.now(), ...before.map((time) => time + 1)));
}

/**
 * The unit whose door code was scanned, registered or not. Only the registration flow asks
 * this: everything else goes through getSession().
 */
export async function getRegisteringUnit(): Promise<{ unitId: string; unitLabel: string; isRegistered: boolean } | null> {
  const session = await currentSessionRow();
  if (!session?.unit) return null;
  return { unitId: session.unit.id, unitLabel: session.unit.label, isRegistered: session.unit.isRegistered };
}

/**
 * Where a page sends a visitor who has no session: to the registration form if their door
 * code was scanned and nobody has registered the unit yet, otherwise to the landing page.
 */
export async function signedOutPath(): Promise<"/register" | "/"> {
  const unit = await getRegisteringUnit();
  return unit && !unit.isRegistered ? "/register" : "/";
}

/**
 * Which account the browser is signed in to, as a code that says nothing about it; null with no
 * session. The tabs of a browser compare it, to find out that somebody else signed in
 * (src/lib/leave-on-sign-out.ts). A scanned door code counts before anyone has registered.
 */
export async function accountTag(): Promise<string | null> {
  const session = await currentSessionRow();
  const account = session?.unit ? `${session.unit.id} ${session.unit.qrTokenCreatedAt.toISOString()}` : session?.admin?.id;
  return account ? createHash("sha256").update(`tenantnet account tag v1\n${account}`).digest("base64url") : null;
}

export async function requireUnit() {
  const session = await getSession();
  if (!session || session.type !== "unit") {
    throw new Error("Unauthorized");
  }
  return session;
}

export async function requireAdmin() {
  const session = await getSession();
  if (!session || session.type !== "admin") {
    throw new Error("Unauthorized");
  }
  return session;
}

export async function requireSystemAdmin() {
  const session = await getSession();
  if (!session || session.type !== "admin" || !can(session, "manage_buildings")) {
    throw new Error("Unauthorized");
  }
  return session;
}

export async function requireTenantRep() {
  const session = await getSession();
  if (!session || session.type !== "admin" || !can(session, "assign_roles")) {
    throw new Error("Unauthorized");
  }
  return session;
}

export async function requireBuildingAdmin(buildingId: string) {
  const session = await getSession();
  if (!session || session.type !== "admin") {
    throw new Error("Unauthorized");
  }
  if (can(session, "manage_buildings")) return session;
  if (can(session, "assign_roles") && session.buildingId === buildingId) return session;
  throw new Error("Unauthorized");
}

export async function requireAnyAdmin() {
  const session = await getSession();
  if (!session || session.type !== "admin") {
    throw new Error("Unauthorized");
  }
  return session;
}

/** Get the buildingId from any session type. Returns null for a system admin with no building context. */
export function sessionBuildingId(session: NonNullable<SessionData>): string | null {
  if (session.type === "unit") return session.buildingId;
  return session.buildingId;
}

/**
 * Deletes every session that has expired, and says how many there were. An expired session
 * is never accepted again, so nothing else would remove its row. This runs each time someone
 * signs in; a scheduled job may call it as well.
 */
export async function deleteExpiredSessions(): Promise<number> {
  const { count } = await prisma.session.deleteMany({ where: { expiresAt: { lt: new Date() } } });
  return count;
}

export async function createUnitSession(unitId: string, buildingId: string): Promise<string> {
  const token = randomBytes(32).toString("hex");
  const expiresAt = new Date();
  expiresAt.setDate(expiresAt.getDate() + SESSION_DURATION_DAYS);

  await prisma.session.create({
    data: { unitId, buildingId, tokenHash: sessionTokenHash(token), expiresAt },
  });
  await deleteExpiredSessions();

  return token;
}

export async function createAdminSession(adminId: string, buildingId: string | null): Promise<string> {
  const token = randomBytes(32).toString("hex");
  const expiresAt = new Date();
  expiresAt.setDate(expiresAt.getDate() + SESSION_DURATION_DAYS);

  await prisma.session.create({
    data: { adminId, buildingId, tokenHash: sessionTokenHash(token), expiresAt },
  });
  await deleteExpiredSessions();

  return token;
}

export function setSessionCookie(token: string) {
  return {
    name: COOKIE_NAME,
    value: token,
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax" as const,
    maxAge: SESSION_DURATION_DAYS * 24 * 60 * 60,
    path: "/",
  };
}
