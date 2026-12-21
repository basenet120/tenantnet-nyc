import { NextResponse } from "next/server";
import { randomBytes } from "crypto";
import { ACCOUNT_LIMITS, boundedText, normalizeEmail } from "@/lib/account-input";
import { afterResponse } from "@/lib/after-response";
import { audited, roleValue } from "@/lib/audit-log";
import { getSession, sessionBuildingId } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { sendMgmtRepInvite } from "@/lib/email";
import { hashPassword } from "@/lib/passwords";
import { MANAGEMENT_REP, can } from "@/lib/permissions";
import { callerKey, enforceRateLimitFor } from "@/lib/rate-limit";

// Every invite creates an account and sends an email to an address the caller chooses.
const INVITE_RATE_LIMIT = { limit: 10, windowMs: 60 * 60 * 1000 };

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

  const alreadyExists = () => NextResponse.json({ error: "An admin with this email already exists" }, { status: 409 });

  // Check if admin with this email already exists
  const existing = await prisma.admin.findUnique({ where: { email }, select: { id: true } });
  if (existing) return alreadyExists();

  const tempPassword = randomBytes(8).toString("hex");
  const passwordHash = await hashPassword(tempPassword);

  const building = await prisma.building.findUnique({
    where: { id: buildingId },
    select: { name: true },
  });

  try {
    await audited(session, async (tx, record) => {
      const invited = await tx.admin.create({
        data: {
          email,
          passwordHash,
          name: name || null,
          invitedBy: session.adminId,
          memberships: { create: { buildingId, builtIn: MANAGEMENT_REP } },
        },
      });
      // The role, not the person: the log names nobody.
      await record({ kind: "role_granted", buildingId, subjectId: invited.id, details: { role: roleValue(MANAGEMENT_REP) } });
    });
  } catch (error) {
    // Someone else was given the address between the check above and this write.
    if ((error as { code?: string }).code === "P2002") return alreadyExists();
    throw error;
  }

  // Send invite email once the response has gone out
  await afterResponse(() => sendMgmtRepInvite(email, building?.name ?? "your building", tempPassword));

  return NextResponse.json({ success: true });
}
