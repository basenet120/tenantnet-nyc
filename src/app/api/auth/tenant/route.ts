import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import bcrypt from "bcryptjs";
import { prisma } from "@/lib/db";
import { createUnitSession, createAdminSession, setSessionCookie } from "@/lib/auth";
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

  // Try tenant first
  const unit = isEmail
    ? await prisma.unit.findFirst({ where: { email: identifier } })
    : await prisma.unit.findUnique({ where: { username: identifier } });

  if (unit?.isRegistered && unit.passwordHash) {
    const valid = await bcrypt.compare(password, unit.passwordHash);
    if (valid) {
      const token = await createUnitSession(unit.id, unit.buildingId);
      const cookieStore = await cookies();
      cookieStore.set(setSessionCookie(token));
      return NextResponse.json({ success: true });
    }
  }

  // Try admin (email only)
  if (isEmail) {
    const admin = await prisma.admin.findUnique({ where: { email: identifier } });
    if (admin) {
      const valid = await bcrypt.compare(password, admin.passwordHash);
      if (valid) {
        const token = await createAdminSession(admin.id, admin.buildingId);
        const cookieStore = await cookies();
        cookieStore.set(setSessionCookie(token));
        return NextResponse.json({ success: true });
      }
    }
  }

  return NextResponse.json(
    { error: "Invalid credentials" },
    { status: 401 },
  );
}
