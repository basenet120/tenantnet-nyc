import { NextResponse } from "next/server";
import type { Prisma } from "@/generated/prisma/client";
import { getSession, sessionBuildingId, type SessionData } from "./auth";
import { prisma } from "./db";
import { BOARD_MODES, GOVERNANCE_MODES, isOneOf, type ActiveMode, type BoardMode, type Majority } from "./governance-limits";
import { can, onTenantSide, type Permission } from "./permissions";
import type { PostViewer } from "./post-filters";
import { callerKey, enforceRateLimitFor } from "./rate-limit";

// THE rule for associations and boards: who is shown that a building has one, its meetings,
// its motions and votes, its offices, committees and figures. Every page, route and count
// reads them through the `where` of the function named after the thing, combined through AND
// as with posts. What a viewer is not shown answers 404, exactly as what does not exist.
//
// 1. A building has a mode, which a system admin sets. With none, every function below
//    matches nothing: the mode is part of each `where`, so it cannot be forgotten.
// 2. The side is asked first. The tenant side (the building's units, and its admins on that
//    side) is shown the building's records in every mode.
// 3. The management side is shown nothing of an association, not even the mode. Of a board
//    it reads the open sessions with their agendas and published minutes, and the results,
//    as totals, of the motions voted at them. Nothing else: no motion before it is closed,
//    not who may vote or voted, no office, committee, weight or figure. It writes nothing.
// 4. A closed session is a board's, and is for whoever holds "board". Nobody else is given
//    a sign of it, a system admin included: see also lockMeeting() in ./meetings.ts and
//    readAuditLog() in ./audit-log.ts.
// 5. What is being written (a draft of a motion, a draft of minutes) is for whoever writes
//    it and nobody else: "association", or "board" for a closed session.
// 6. How a unit voted: see ./motions.ts.
// 7. An office and a committee seat are a household's, not an apartment's: they are stored
//    with the unit's qr_token_created_at (ownerSince), and shown while the two are equal.

type Session = NonNullable<SessionData>;
export type AdminSession = Extract<Session, { type: "admin" }>;
type Db = Prisma.TransactionClient;

/** Whether `viewer` is on the tenant side of its building: a unit, or an admin whose role is on that side. */
export const readsAsTenantSide = (viewer: PostViewer): boolean => viewer.type === "unit" || onTenantSide(viewer);

const inMode = (modes: readonly ActiveMode[]) => ({ governance: { mode: { in: [...modes] } } });

/** The building `viewer` is in, while it has a mode this viewer is told of. Null: no building. */
function buildingInMode(viewer: PostViewer): { buildingId: string; building: Prisma.BuildingWhereInput } | null {
  // Prisma drops a filter whose value is undefined: no building must mean nothing, never every building.
  if (typeof viewer.buildingId !== "string" || !viewer.buildingId) return null;
  return { buildingId: viewer.buildingId, building: inMode(readsAsTenantSide(viewer) ? GOVERNANCE_MODES : BOARD_MODES) };
}

/** The same for what the management side is never shown, whatever the mode. */
const tenantSideOnly = (viewer: PostViewer) => (readsAsTenantSide(viewer) ? buildingInMode(viewer) : null);

const NOTHING = { id: { in: [] as string[] } };

/** The meetings `viewer` is shown, each with its agenda and its published minutes. */
export function meetingWhere(viewer: PostViewer): Prisma.MeetingWhereInput {
  const scope = buildingInMode(viewer);
  if (!scope) return NOTHING;
  // The meeting's own mode is asked too: a board's, whatever the building's became since.
  if (!readsAsTenantSide(viewer)) return { ...scope, closed: false, mode: { in: [...BOARD_MODES] } };
  if (!can(viewer, "board")) return { ...scope, closed: false };
  return { ...scope, OR: [{ closed: false }, { closed: true, building: inMode(BOARD_MODES) }] };
}

/** The motions `viewer` is shown: the ones that were opened, and drafts to whoever writes them. */
export function motionWhere(viewer: PostViewer): Prisma.MotionWhereInput {
  const scope = buildingInMode(viewer);
  if (!scope) return NOTHING;
  if (!readsAsTenantSide(viewer)) return { ...scope, status: "closed", mode: { in: [...BOARD_MODES] }, meeting: { closed: false } };
  return can(viewer, "association") ? scope : { ...scope, status: { in: ["open", "closed"] } };
}

/** The committees `viewer` is shown. Who sits on one: householdsIn(). */
export function committeeWhere(viewer: PostViewer): Prisma.CommitteeWhereInput {
  return tenantSideOnly(viewer) ?? NOTHING;
}

/** The offices `viewer` is shown. Who holds one: householdsIn(). */
export function officeWhere(viewer: PostViewer): Prisma.OfficeHolderWhereInput {
  return tenantSideOnly(viewer) ?? NOTHING;
}

/** The lines of a board's figures `viewer` is shown: the tenant side's, and a board's only. */
export function figureWhere(viewer: PostViewer): Prisma.FinancialFigureWhereInput {
  const scope = tenantSideOnly(viewer);
  return scope ? { ...scope, building: inMode(BOARD_MODES) } : NOTHING;
}

/**
 * The units whose weights `viewer` is shown: every unit of its board's building, to whoever
 * enters them. Nobody else reads the list: next to the total that may vote on an open
 * motion, it would tell which units have registered.
 */
export function weighedUnitWhere(viewer: PostViewer): Prisma.UnitWhereInput {
  const scope = tenantSideOnly(viewer);
  return scope && can(viewer, "board") ? { ...scope, building: inMode(BOARD_MODES) } : NOTHING;
}

/** What is read of a unit to show an office or a seat it holds: its label, and whether the household is still there. */
export const HELD_BY = { unitId: true, ownerSince: true, unit: { select: { label: true, qrTokenCreatedAt: true } } } as const;
type HeldBy = { ownerSince: Date; unit: { qrTokenCreatedAt: Date } };

/** The offices or seats whose household still holds its unit. The others are nobody's. */
export const householdsIn = <Held extends HeldBy>(held: Held[]): Held[] => held.filter((one) => one.ownerSince.getTime() === one.unit.qrTokenCreatedAt.getTime());

/** A building's mode and voting rules, as a viewer who may know of them is given them. */
export type Governance = { buildingId: string; buildingName: string; mode: ActiveMode; quorumPercent: number; majorityRule: Majority };

/** Whether a board governs in `mode`. */
export const isBoard = (mode: ActiveMode | "none"): mode is BoardMode => isOneOf(BOARD_MODES, mode);

/** The governance of the building `viewer` is in, or null: it has none, or none this viewer is told of. */
export async function governanceOf(viewer: PostViewer): Promise<Governance | null> {
  const scope = buildingInMode(viewer);
  if (!scope) return null;
  const row = await prisma.buildingGovernance.findFirst({
    where: scope,
    select: { buildingId: true, mode: true, quorumPercent: true, majorityRule: true, building: { select: { name: true } } },
  });
  if (!row || row.mode === "none") return null;
  return { buildingId: row.buildingId, buildingName: row.building.name, mode: row.mode, quorumPercent: row.quorumPercent, majorityRule: row.majorityRule };
}

/**
 * The mode and the rules of a building, inside a transaction that writes something of its
 * governance. The row stays as it is until the transaction ends: a mode is not changed
 * while a meeting is being called in it. Null when the building has no mode by now.
 */
export async function modeWhileWriting(tx: Db, buildingId: string): Promise<{ mode: ActiveMode; quorumPercent: number; majorityRule: Majority } | null> {
  const [row] = await tx.$queryRaw<{ mode: ActiveMode | "none"; quorumPercent: number; majorityRule: Majority }[]>`
    SELECT "mode"::text AS "mode", "quorum_percent" AS "quorumPercent", "majority_rule"::text AS "majorityRule"
      FROM "building_governance" WHERE "building_id" = ${buildingId} FOR SHARE`;
  return row && row.mode !== "none" ? { ...row, mode: row.mode } : null;
}

// ─── Routes ──────────────────────────────────────────────

/** What the routes that keep these records allow one admin in an hour, counted together. */
export const GOVERNANCE_RATE_LIMIT = { limit: 120, windowMs: 60 * 60 * 1000 };

const refusal = (error: string, status: number, headers?: HeadersInit) => ({ refusal: NextResponse.json({ error }, { status, headers }) });

export const notFoundResponse = (what: string) => NextResponse.json({ error: `${what} not found` }, { status: 404 });

/** Postgres cannot look up a NUL character: such an id names nothing. */
export const namesRow = (id: unknown): id is string => typeof id === "string" && Boolean(id) && !id.includes("\0");

/**
 * Who may keep an association's or a board's records, and in which building: an admin whose role holds
 * one of `permissions`, inside a building that has a mode; or the answer to refuse with. An
 * admin without the permission is answered before the mode is looked at, so the answer
 * says nothing of it.
 */
export async function governanceKeeper(...permissions: Permission[]): Promise<{ session: AdminSession; buildingId: string; mode: ActiveMode } | { refusal: NextResponse }> {
  const session = await getSession();
  if (!session || session.type !== "admin") return refusal("Unauthorized", 401);
  if (!permissions.some((permission) => can(session, permission))) return refusal("Forbidden", 403);
  const buildingId = sessionBuildingId(session);
  if (!buildingId) return refusal("Enter a building first", 400);
  const governance = await governanceOf(session);
  if (!governance) return refusal("Not found", 404);
  const limited = enforceRateLimitFor(callerKey(session), "governance", GOVERNANCE_RATE_LIMIT);
  if (limited) return refusal("Too many changes. Please try again later.", 429, { "Retry-After": String(limited.retryAfterSeconds) });
  return { session, buildingId, mode: governance.mode };
}

/** The same for what only a board has: its members alone, and not found where no board governs. */
export async function boardKeeper(): Promise<{ session: AdminSession; buildingId: string; mode: BoardMode } | { refusal: NextResponse }> {
  const who = await governanceKeeper("board");
  if ("refusal" in who) return who;
  return isBoard(who.mode) ? { ...who, mode: who.mode } : refusal("Not found", 404);
}

// ─── What a request may store ────────────────────────────

/** Text that was refused, with what to tell the caller. */
export class Refused extends Error {}

/** The body of a request, as an object. Anything else is an empty one, whose fields are then refused as missing. */
export async function bodyOf(request: Request): Promise<Record<string, unknown>> {
  const body: unknown = await request.json().catch(() => null);
  return body !== null && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
}

/** `value` trimmed: text of at most `max` characters. Postgres cannot store a NUL character. */
export function textOf(value: unknown, what: string, max: number, { required = false } = {}): string {
  if (value === undefined && !required) return "";
  if (typeof value !== "string" || value.includes("\0")) throw new Refused(`${what} must be text`);
  const text = value.trim();
  if (required && !text) throw new Refused(`${what} is required`);
  if (text.length > max) throw new Refused(`${what} is too long. Maximum ${max} characters`);
  return text;
}

/** Reads a request with `read`, or gives the 400 that says what was wrong with it. */
export async function readInput<Input>(request: Request, read: (body: Record<string, unknown>) => Input): Promise<{ input: Input } | { refusal: NextResponse }> {
  try {
    return { input: read(await bodyOf(request)) };
  } catch (error) {
    if (error instanceof Refused) return refusal(error.message, 400);
    throw error;
  }
}
