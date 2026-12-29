import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { prisma } from "@/lib/db";
import { adminHome, createAdminSession, setSessionCookie } from "@/lib/auth";
import { passwordMatches } from "@/lib/passwords";
import { roleStamp } from "@/lib/permissions";
import { enforceRateLimit } from "@/lib/rate-limit";

// Limit credential-guessing: 10 attempts per IP per 15 minutes.
const LOGIN_RATE_LIMIT = { limit: 10, windowMs: 15 * 60 * 1000 };

/** What an account is told that has no role in any building any more: there is nothing for it to sign in to. */
const NO_ROLE_ANYWHERE = "This account has no role in any building any more. Ask a tenant rep of your building.";

export async function POST(request: Request) {
  const limited = enforceRateLimit(request, "login:admin", LOGIN_RATE_LIMIT);
  if (limited) {
    return NextResponse.json(
      { error: "Too many login attempts. Please try again later." },
      { status: 429, headers: { "Retry-After": String(limited.retryAfterSeconds) } },
    );
  }

  const body = await request.json().catch(() => null);
  // Admin emails are stored in lowercase. The address is not checked against a pattern
  // here: whatever is stored for an admin must stay able to sign in.
  const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
  const password = typeof body?.password === "string" ? body.password : "";

  if (!email || !password || email.length > 320 || password.length > 1024) {
    return NextResponse.json(
      { error: "Email and password are required" },
      { status: 400 },
    );
  }

  const admin = await prisma.admin.findUnique({ where: { email } });

  // The password is checked even when no admin has the address, so that answer takes as long.
  if (!(await passwordMatches(password, admin?.passwordHash)) || !admin) {
    return NextResponse.json(
      { error: "Invalid email or password" },
      { status: 401 },
    );
  }

  // The password was right, so saying this tells nobody anything they could not sign in to see.
  const home = await adminHome(admin.id);
  if (!home) {
    return NextResponse.json({ error: NO_ROLE_ANYWHERE }, { status: 403 });
  }

  // The session starts in the building the account has had a role in the longest. An
  // account with a role in several goes on from there with the building switcher.
  const token = await createAdminSession(admin.id, home.buildingId);
  const cookieStore = await cookies();
  cookieStore.set(setSessionCookie(token));

  return NextResponse.json({ success: true, role: roleStamp(home.role) });
}
