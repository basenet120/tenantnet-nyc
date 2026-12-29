import { NextResponse } from "next/server";
import { ACCOUNT_LIMITS, boundedText, normalizeEmail } from "@/lib/account-input";
import { afterResponse } from "@/lib/after-response";
import { getSession, sessionBuildingId, type SessionData } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { can } from "@/lib/permissions";
import { callerKey, enforceRateLimitFor } from "@/lib/rate-limit";
import { INVITE_RATE_LIMIT, announceRole, giveRole, mayGive, membersAndRoles } from "@/lib/role-assignment";
import { chosenRole } from "@/lib/roles";

// The admin accounts of the building the caller is in: who has which role there, and
// giving an account a role. For whoever holds "assign_roles" in that building, which no
// role on the management side can. The rules are in src/lib/role-assignment.ts.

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
  // A system admin gives roles in a building after entering it, never in every one.
  const buildingId = sessionBuildingId(session);
  if (!buildingId) {
    return { refusal: NextResponse.json({ error: "Enter a building first" }, { status: 400 }) };
  }
  return { session, buildingId };
}

/** Who has which role in the building, and the roles the caller may give. */
export async function GET() {
  const who = await assigner();
  if ("refusal" in who) return who.refusal;
  return NextResponse.json(await membersAndRoles(who.session, who.buildingId));
}

/**
 * Gives the account with an address a role in the building: `{ email, name?, role }`, where
 * `role` is the key of a built-in role of a building or the id of a defined one. An address
 * with no account is sent a temporary password; one that has an account keeps it and has
 * one more building. Both are answered alike.
 */
export async function POST(request: Request) {
  const who = await assigner();
  if ("refusal" in who) return who.refusal;
  const { session, buildingId } = who;

  const parsed: unknown = await request.json().catch(() => null);
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  }
  const body = parsed as Record<string, unknown>;

  const email = normalizeEmail(body.email);
  if (!email) {
    return NextResponse.json({ error: "Invalid email address" }, { status: 400 });
  }
  const name = boundedText(body.name, ACCOUNT_LIMITS.name);
  if (name === null) {
    return NextResponse.json({ error: "Name is too long" }, { status: 400 });
  }
  if (typeof body.role !== "string" || !body.role) {
    return NextResponse.json({ error: "Choose a role" }, { status: 400 });
  }
  const choice = await chosenRole(body.role);
  if (!choice) {
    return NextResponse.json({ error: "Role not found" }, { status: 404 });
  }
  // Nobody gives a role that holds more than their own.
  if (!mayGive(session, choice.role)) {
    return NextResponse.json({ error: "That role holds more than yours: it is not yours to give" }, { status: 403 });
  }

  // Counted with the invitations of a management rep, once the request is known to be one
  // that would be carried out: each makes an account or sends an email to an address the
  // caller picks.
  const limited = enforceRateLimitFor(callerKey(session), "invite-mgmt", INVITE_RATE_LIMIT);
  if (limited) {
    return NextResponse.json(
      { error: "Too many invites. Please try again later." },
      { status: 429, headers: { "Retry-After": String(limited.retryAfterSeconds) } },
    );
  }

  const building = await prisma.building.findUnique({ where: { id: buildingId }, select: { name: true } });
  const given = await giveRole(session, buildingId, { email, name: name || null }, choice);
  if ("refused" in given) {
    return NextResponse.json({ error: "That address already has a role in this building, or cannot be given one" }, { status: 409 });
  }

  await afterResponse(() => announceRole(given, email, building?.name ?? "your building", choice));

  return NextResponse.json({ success: true });
}
