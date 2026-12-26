import { NextRequest, NextResponse } from "next/server";
import { cookies } from "next/headers";
import type { Prisma } from "@/generated/prisma/client";
import { ACCOUNT_LIMITS, USERNAME_PATTERN, boundedText, normalizeEmail, passwordProblem } from "@/lib/account-input";
import { getSession, sessionTokenHash } from "@/lib/auth";
import { COOKIE_NAME } from "@/lib/constants";
import { prisma } from "@/lib/db";
import { messageTags, removeOtherBrowsers, secretsIn } from "@/lib/messages";
import { hashPassword, limitPasswordGuesses, passwordMatches } from "@/lib/passwords";
import { callerKey, enforceRateLimitFor } from "@/lib/rate-limit";

type Session = NonNullable<Awaited<ReturnType<typeof getSession>>>;
type Body = Record<string, unknown>;

// "Username is taken" and "email is in use" cannot be avoided, and they tell the caller that
// an account exists somewhere on the site. A unit gets ten changes of either an hour.
const IDENTITY_RATE_LIMIT = { limit: 10, windowMs: 60 * 60 * 1000 };

const badRequest = (error: string) => NextResponse.json({ error }, { status: 400 });

const tooManyRequests = (retryAfterSeconds: number) =>
  NextResponse.json(
    { error: "Too many attempts. Please try again later." },
    { status: 429, headers: { "Retry-After": String(retryAfterSeconds) } },
  );

// GET current user settings
export async function GET() {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  if (session.type === "admin") {
    const admin = await prisma.admin.findUnique({
      where: { id: session.adminId },
      select: {
        email: true,
        name: true,
      },
    });
    // Left out for an admin who takes no part in messages: nothing tells it that others do.
    const tags = await messageTags(session);
    // The role the account has in the building it is in, as a session names one.
    return NextResponse.json({
      type: "admin",
      firstName: admin?.name || null,
      lastName: null,
      email: admin?.email || null,
      username: null,
      phone: null,
      label: session.role || "admin",
      role: session.role,
      notifyNewPosts: false,
      notifyComments: false,
      notifyStatusChange: false,
      notifyBulletins: false,
      ...(tags.length > 0 && { messageTags: tags }),
    });
  }

  const unit = await prisma.unit.findUnique({
    where: { id: session.unitId },
    select: {
      firstName: true,
      lastName: true,
      email: true,
      username: true,
      phone: true,
      label: true,
      notifyNewPosts: true,
      notifyComments: true,
      notifyStatusChange: true,
      notifyBulletins: true,
    },
  });

  return NextResponse.json({ type: "unit", ...unit, messageTags: await messageTags(session) });
}

// PATCH update settings
export async function PATCH(request: NextRequest) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const parsed: unknown = await request.json().catch(() => null);
  const body = (parsed !== null && typeof parsed === "object" ? parsed : {}) as Body;

  return session.type === "admin" ? changeAdminPassword(session, body) : updateUnit(session, body);
}

/**
 * Refuses unless the request carries the caller's current password. Returns the response to
 * send, or null if the password is right. A signed-in caller may be someone at an unlocked
 * phone: that is why it is asked for before a password or an email changes, and may be
 * guessed only so often.
 */
async function wrongCurrentPassword(session: Session, body: Body, storedHash: string | null) {
  const currentPassword = body.currentPassword;
  if (typeof currentPassword !== "string" || !currentPassword || currentPassword.length > 1024) {
    return badRequest("Your current password is required to change your email or password");
  }

  const limited = limitPasswordGuesses(session);
  if (limited) return tooManyRequests(limited.retryAfterSeconds);

  if (!(await passwordMatches(currentPassword, storedHash))) {
    return NextResponse.json({ error: "Current password is incorrect" }, { status: 401 });
  }
  return null;
}

/** The session this request came in on, as its row names it. A password change ends every other one. */
async function currentSessionTokenHash() {
  return sessionTokenHash((await cookies()).get(COOKIE_NAME)?.value ?? "");
}

// An admin's address and name are set by whoever invited them, and its role by whoever assigns roles. The password is theirs.
async function changeAdminPassword(session: Extract<Session, { type: "admin" }>, body: Body) {
  if (!body.newPassword) {
    return badRequest("No changes provided");
  }
  const newPassword = typeof body.newPassword === "string" ? body.newPassword : "";
  const problem = passwordProblem(newPassword);
  if (problem) return badRequest(`New ${problem.toLowerCase()}`);

  const admin = await prisma.admin.findUnique({ where: { id: session.adminId }, select: { passwordHash: true } });
  const refusal = await wrongCurrentPassword(session, body, admin?.passwordHash ?? null);
  if (refusal) return refusal;

  // Whoever else holds a session, or a reset link, for this admin loses it with the old password,
  // and so does every browser that reads its messages, but the one this comes from.
  const passwordHash = await hashPassword(newPassword);
  const tokenHash = await currentSessionTokenHash();
  await prisma.$transaction(async (tx) => {
    await tx.admin.update({ where: { id: session.adminId }, data: { passwordHash } });
    await tx.session.deleteMany({ where: { adminId: session.adminId, tokenHash: { not: tokenHash } } });
    await tx.passwordResetToken.deleteMany({ where: { adminId: session.adminId } });
    await removeOtherBrowsers(tx, { adminId: session.adminId }, secretsIn(body.messageSecrets));
  });

  return NextResponse.json({ success: true });
}

async function updateUnit(session: Extract<Session, { type: "unit" }>, body: Body) {
  const data: Prisma.UnitUpdateInput = {};

  // Profile updates
  if (body.firstName !== undefined) {
    const firstName = boundedText(body.firstName, ACCOUNT_LIMITS.name);
    if (firstName === null) return badRequest("First name is too long");
    if (!firstName) return badRequest("First name cannot be empty");
    data.firstName = firstName;
  }

  if (body.lastName !== undefined) {
    const lastName = boundedText(body.lastName, ACCOUNT_LIMITS.name);
    if (lastName === null) return badRequest("Last name is too long");
    data.lastName = lastName || null;
  }

  if (body.phone !== undefined) {
    const phone = boundedText(body.phone, ACCOUNT_LIMITS.phone);
    if (phone === null) return badRequest("Phone number is too long");
    data.phone = phone || null;
  }

  // Notification preferences
  for (const preference of ["notifyNewPosts", "notifyComments", "notifyStatusChange", "notifyBulletins"] as const) {
    const value = body[preference];
    if (value === undefined) continue;
    if (typeof value !== "boolean") return badRequest("Notification preferences are on or off");
    data[preference] = value;
  }

  const unit = await prisma.unit.findUnique({
    where: { id: session.unitId },
    select: { email: true, username: true, passwordHash: true },
  });
  if (!unit) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let email: string | undefined;
  if (body.email !== undefined) {
    const normalized = normalizeEmail(body.email);
    if (!normalized) return badRequest("Invalid email address");
    // The form sends the whole profile every time: only a different address is a change.
    if (normalized !== unit.email) email = normalized;
  }

  let username: string | undefined;
  if (body.username !== undefined) {
    const clean = typeof body.username === "string" ? body.username.trim().toLowerCase() : "";
    if (!USERNAME_PATTERN.test(clean)) {
      return badRequest("Username must be 3-20 characters, lowercase letters, numbers, underscores");
    }
    if (clean !== unit.username) username = clean;
  }

  let newPassword: string | undefined;
  if (body.newPassword) {
    newPassword = typeof body.newPassword === "string" ? body.newPassword : "";
    const problem = passwordProblem(newPassword);
    if (problem) return badRequest(`New ${problem.toLowerCase()}`);
  }

  if (email !== undefined || username !== undefined) {
    const limited = enforceRateLimitFor(callerKey(session), "settings:identity", IDENTITY_RATE_LIMIT);
    if (limited) return tooManyRequests(limited.retryAfterSeconds);
  }

  // The address is where a password reset link is sent, so it is guarded like the password.
  // This comes before the "already in use" answers: they are only for the account's owner.
  if (email !== undefined || newPassword !== undefined) {
    const refusal = await wrongCurrentPassword(session, body, unit.passwordHash);
    if (refusal) return refusal;
  }

  if (username !== undefined) {
    const existing = await prisma.unit.findUnique({ where: { username }, select: { id: true } });
    if (existing) {
      return NextResponse.json({ error: "Username is already taken" }, { status: 409 });
    }
    data.username = username;
  }

  if (email !== undefined) {
    const existing = await prisma.unit.findUnique({ where: { email }, select: { id: true } });
    if (existing) {
      return NextResponse.json({ error: "Email is already in use" }, { status: 409 });
    }
    data.email = email;
  }

  if (newPassword !== undefined) {
    data.passwordHash = await hashPassword(newPassword);
  }

  if (Object.keys(data).length === 0) {
    return badRequest("No changes provided");
  }

  const tokenHash = await currentSessionTokenHash();
  try {
    await prisma.$transaction(async (tx) => {
      await tx.unit.update({ where: { id: session.unitId }, data });
      // A reset link already sent would otherwise outlive the password or the address it was sent to.
      if (email !== undefined || newPassword !== undefined) await tx.passwordResetToken.deleteMany({ where: { unitId: session.unitId } });
      if (newPassword !== undefined) {
        // Whoever else holds a session for this unit loses it with the old password, and so does
        // every browser that reads its messages, but the one this comes from.
        await tx.session.deleteMany({ where: { unitId: session.unitId, tokenHash: { not: tokenHash } } });
        await removeOtherBrowsers(tx, { unitId: session.unitId }, secretsIn(body.messageSecrets));
      }
    });
  } catch (error) {
    // Another unit took the username or the address between the checks above and this write.
    if ((error as { code?: string }).code === "P2002") {
      return NextResponse.json({ error: "Username or email is already in use" }, { status: 409 });
    }
    throw error;
  }

  return NextResponse.json({ success: true });
}
