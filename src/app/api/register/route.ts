import { NextRequest, NextResponse } from "next/server";
import { ACCOUNT_LIMITS, USERNAME_PATTERN, boundedText, normalizeEmail, passwordProblem } from "@/lib/account-input";
import { afterResponse } from "@/lib/after-response";
import { getRegisteringUnit } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { sendWelcomeEmail } from "@/lib/email";
import { hashPassword } from "@/lib/passwords";
import { enforceRateLimitFor } from "@/lib/rate-limit";

// The answers "username is taken" and "email is in use" cannot be avoided, and they tell the
// caller that an account exists somewhere on the site. A unit gets ten tries an hour.
const REGISTER_RATE_LIMIT = { limit: 10, windowMs: 60 * 60 * 1000 };

export async function POST(request: NextRequest) {
  const unit = await getRegisteringUnit();
  if (!unit) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  // Prevent re-registration
  if (unit.isRegistered) {
    return NextResponse.json({ error: "Already registered. Use settings to update your profile." }, { status: 409 });
  }

  const limited = enforceRateLimitFor(`unit:${unit.unitId}`, "register", REGISTER_RATE_LIMIT);
  if (limited) {
    return NextResponse.json(
      { error: "Too many attempts. Please try again later." },
      { status: 429, headers: { "Retry-After": String(limited.retryAfterSeconds) } },
    );
  }

  const body = ((await request.json().catch(() => null)) ?? {}) as Record<string, unknown>;

  const firstName = boundedText(body.firstName, ACCOUNT_LIMITS.name);
  const lastName = boundedText(body.lastName, ACCOUNT_LIMITS.name);
  const phone = boundedText(body.phone, ACCOUNT_LIMITS.phone);
  if (firstName === null || lastName === null || phone === null) {
    return NextResponse.json({ error: "A field is too long" }, { status: 400 });
  }

  // Validate required fields
  if (!firstName || !body.email || !body.username || !body.password) {
    return NextResponse.json(
      { error: "First name, email, username, and password are required" },
      { status: 400 },
    );
  }

  const email = normalizeEmail(body.email);
  if (!email) {
    return NextResponse.json({ error: "Invalid email address" }, { status: 400 });
  }

  // Validate username: lowercase alphanumeric + underscores, 3-20 chars
  const username = typeof body.username === "string" ? body.username.trim().toLowerCase() : "";
  if (!USERNAME_PATTERN.test(username)) {
    return NextResponse.json(
      { error: "Username must be 3-20 characters, lowercase letters, numbers, and underscores only" },
      { status: 400 },
    );
  }

  const password = typeof body.password === "string" ? body.password : "";
  const problem = passwordProblem(password);
  if (problem) {
    return NextResponse.json({ error: problem }, { status: 400 });
  }

  // Check username uniqueness
  const existingUsername = await prisma.unit.findUnique({ where: { username }, select: { id: true } });
  if (existingUsername && existingUsername.id !== unit.unitId) {
    return NextResponse.json({ error: "Username is already taken" }, { status: 409 });
  }

  // Check email uniqueness
  const existingEmail = await prisma.unit.findUnique({ where: { email }, select: { id: true } });
  if (existingEmail && existingEmail.id !== unit.unitId) {
    return NextResponse.json({ error: "Email is already in use" }, { status: 409 });
  }

  const passwordHash = await hashPassword(password);

  try {
    await prisma.unit.update({
      where: { id: unit.unitId },
      data: {
        firstName,
        lastName: lastName || null,
        email,
        username,
        passwordHash,
        phone: phone || null,
        isRegistered: true,
      },
    });
  } catch (error) {
    // Another unit took the username or the address between the checks above and this write.
    if ((error as { code?: string }).code === "P2002") {
      return NextResponse.json({ error: "Username or email is already in use" }, { status: 409 });
    }
    throw error;
  }

  // Send welcome email once the response has gone out
  await afterResponse(() => sendWelcomeEmail(email, firstName, unit.unitLabel));

  return NextResponse.json({ success: true, unitLabel: unit.unitLabel });
}
