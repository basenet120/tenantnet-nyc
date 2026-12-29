import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { prisma } from "@/lib/db";
import { adminHome, createUnitSession, createAdminSession, setSessionCookie } from "@/lib/auth";
import { passwordMatches } from "@/lib/passwords";
import { enforceRateLimit } from "@/lib/rate-limit";

// Limit credential-guessing: 10 attempts per IP per 15 minutes.
const LOGIN_RATE_LIMIT = { limit: 10, windowMs: 15 * 60 * 1000 };

export async function POST(request: Request) {
  const limited = enforceRateLimit(request, "login:tenant", LOGIN_RATE_LIMIT);
  if (limited) {
    return NextResponse.json(
      { error: "Too many login attempts. Please try again later." },
      { status: 429, headers: { "Retry-After": String(limited.retryAfterSeconds) } },
    );
  }

  const body = await request.json().catch(() => null);
  const username = typeof body?.username === "string" ? body.username : "";
  const password = typeof body?.password === "string" ? body.password : "";

  if (!username || !password || username.length > 320 || password.length > 1024) {
    return NextResponse.json(
      { error: "Username or email and password are required" },
      { status: 400 },
    );
  }

  const identifier = username.trim().toLowerCase();
  const isEmail = identifier.includes("@");

  // Try tenant first. Emails and usernames are stored in lowercase.
  const unit = await prisma.unit.findUnique({
    where: isEmail ? { email: identifier } : { username: identifier },
    select: { id: true, buildingId: true, isRegistered: true, passwordHash: true },
  });

  // A password is checked at each step even when no account was found, so a wrong guess
  // takes as long for an account that does not exist as for one that does.
  if ((await passwordMatches(password, unit?.isRegistered ? unit.passwordHash : null)) && unit) {
    const token = await createUnitSession(unit.id, unit.buildingId);
    const cookieStore = await cookies();
    cookieStore.set(setSessionCookie(token));
    return NextResponse.json({ success: true });
  }

  // Try admin (email only)
  if (isEmail) {
    const admin = await prisma.admin.findUnique({ where: { email: identifier } });
    if ((await passwordMatches(password, admin?.passwordHash)) && admin) {
      // An account with no role in any building has nothing to sign in to. The password was
      // right, so saying so tells nobody anything they could not sign in to see.
      const home = await adminHome(admin.id);
      if (!home) {
        return NextResponse.json({ error: "This account has no role in any building any more. Ask a tenant rep of your building." }, { status: 403 });
      }
      const token = await createAdminSession(admin.id, home.buildingId);
      const cookieStore = await cookies();
      cookieStore.set(setSessionCookie(token));
      return NextResponse.json({ success: true });
    }
  }

  return NextResponse.json(
    { error: "Invalid credentials" },
    { status: 401 },
  );
}
