import { NextResponse } from "next/server";
import { ACCOUNT_LIMITS, boundedText, normalizeEmail } from "@/lib/account-input";
import { afterResponse } from "@/lib/after-response";
import { getSession, sessionBuildingId } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { MANAGEMENT_REP, can } from "@/lib/permissions";
import { callerKey, enforceRateLimitFor } from "@/lib/rate-limit";
import { INVITE_RATE_LIMIT, announceRole, giveRole } from "@/lib/role-assignment";
import { chosenRole } from "@/lib/roles";

/**
 * Invites a management rep to the building the caller is in: `{ email, name? }`. It gives
 * the built-in role of that name, as POST /api/admin/members gives any role. An address
 * with no account gets one and is emailed a temporary password; an address that has an
 * admin account in another building keeps that account and is a management rep here as well.
 */
export async function POST(request: Request) {
  const session = await getSession();
  if (!session || session.type !== "admin") {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  // Only a role that holds "assign_roles" gives anyone a role: the tenant rep, a system admin.
  if (!can(session, "assign_roles")) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const buildingId = sessionBuildingId(session);
  if (!buildingId) {
    return NextResponse.json({ error: "No building context" }, { status: 400 });
  }

  const limited = enforceRateLimitFor(callerKey(session), "invite-mgmt", INVITE_RATE_LIMIT);
  if (limited) {
    return NextResponse.json(
      { error: "Too many invites. Please try again later." },
      { status: 429, headers: { "Retry-After": String(limited.retryAfterSeconds) } },
    );
  }

  const body = ((await request.json().catch(() => null)) ?? {}) as Record<string, unknown>;

  if (!body.email) {
    return NextResponse.json({ error: "Email is required" }, { status: 400 });
  }
  const email = normalizeEmail(body.email);
  if (!email) {
    return NextResponse.json({ error: "Invalid email address" }, { status: 400 });
  }
  const name = boundedText(body.name, ACCOUNT_LIMITS.name);
  if (name === null) {
    return NextResponse.json({ error: "Name is too long" }, { status: 400 });
  }

  const building = await prisma.building.findUnique({
    where: { id: buildingId },
    select: { name: true },
  });

  // The management rep's role holds nothing that whoever gives roles does not hold.
  const choice = await chosenRole(MANAGEMENT_REP);
  if (!choice) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  // Refused for an account that has a role in this building already, and for a system admin's.
  const given = await giveRole(session, buildingId, { email, name: name || null }, choice);
  if ("refused" in given) {
    return NextResponse.json({ error: "An admin with this email already exists" }, { status: 409 });
  }

  // Send the email once the response has gone out
  await afterResponse(() => announceRole(given, email, building?.name ?? "your building", choice));

  return NextResponse.json({ success: true });
}
