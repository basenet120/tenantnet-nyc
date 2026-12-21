import { NextResponse } from "next/server";
import { getSession, sessionBuildingId, type SessionData } from "@/lib/auth";
import { can } from "@/lib/permissions";
import { callerKey, enforceRateLimitFor } from "@/lib/rate-limit";
import { changeRoleOf, type Changed } from "@/lib/role-assignment";
import { chosenRole } from "@/lib/roles";

// One admin account's role in the building the caller is in: changing it, and taking it
// away. `id` names the membership, as GET /api/admin/members lists it. The rules are in
// src/lib/role-assignment.ts.

// Each change is an entry in the audit log, which is never removed.
const CHANGE_RATE_LIMIT = { limit: 60, windowMs: 60 * 60 * 1000 };

type Context = { params: Promise<{ id: string }> };

type AdminSession = Extract<NonNullable<SessionData>, { type: "admin" }>;

/** Who may ask, and in which building, or the answer to refuse with. */
async function assigner(): Promise<{ session: AdminSession; buildingId: string } | { refusal: NextResponse }> {
  const session = await getSession();
  if (!session || session.type !== "admin") {
    return { refusal: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) };
  }
  if (!can(session, "assign_roles")) {
    return { refusal: NextResponse.json({ error: "Forbidden" }, { status: 403 }) };
  }
  const buildingId = sessionBuildingId(session);
  if (!buildingId) {
    return { refusal: NextResponse.json({ error: "Enter a building first" }, { status: 400 }) };
  }
  const limited = enforceRateLimitFor(callerKey(session), "members", CHANGE_RATE_LIMIT);
  if (limited) {
    return {
      refusal: NextResponse.json({ error: "Too many changes. Please try again later." }, { status: 429, headers: { "Retry-After": String(limited.retryAfterSeconds) } }),
    };
  }
  return { session, buildingId };
}

/** What a change that was not made is answered with. An account of another building is not found. */
function refusal(changed: Extract<Changed, { refused: string }>) {
  if (changed.refused === "not_found") return NextResponse.json({ error: "Admin not found" }, { status: 404 });
  if (changed.refused === "own") return NextResponse.json({ error: "Nobody changes their own role" }, { status: 403 });
  if (changed.refused === "above") return NextResponse.json({ error: "That role holds more than yours: it is not yours to give or to take" }, { status: 403 });
  return NextResponse.json({ error: "That would leave this building with nobody who can give roles. Give someone else a role that can, first." }, { status: 409 });
}

/** Gives the account another role: `{ role }`, the key of a built-in role of a building or the id of a defined one. */
export async function PATCH(request: Request, { params }: Context) {
  const who = await assigner();
  if ("refusal" in who) return who.refusal;

  const body: unknown = await request.json().catch(() => null);
  const named = body !== null && typeof body === "object" ? (body as Record<string, unknown>).role : undefined;
  if (typeof named !== "string" || !named) {
    return NextResponse.json({ error: "Choose a role" }, { status: 400 });
  }
  const choice = await chosenRole(named);
  if (!choice) {
    return NextResponse.json({ error: "Role not found" }, { status: 404 });
  }

  const { id } = await params;
  const changed = await changeRoleOf(who.session, who.buildingId, id, choice);
  if ("refused" in changed) return refusal(changed);
  return NextResponse.json({ id, role: named });
}

/** Takes the account's role in this building away. The account stays, with whatever role it has elsewhere. */
export async function DELETE(_request: Request, { params }: Context) {
  const who = await assigner();
  if ("refusal" in who) return who.refusal;

  const { id } = await params;
  const changed = await changeRoleOf(who.session, who.buildingId, id, null);
  if ("refused" in changed) return refusal(changed);
  return NextResponse.json({ ok: true });
}
