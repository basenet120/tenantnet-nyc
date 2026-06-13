import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import bcrypt from "bcryptjs";
import { prisma } from "@/lib/db";
import { createAdminSession, setSessionCookie } from "@/lib/auth";
import { enforceRateLimit } from "@/lib/rate-limit";

// Limit credential-guessing: 10 attempts per IP per 15 minutes.
const LOGIN_RATE_LIMIT = { limit: 10, windowMs: 15 * 60 * 1000 };

export async function POST(request: Request) {
  const limited = enforceRateLimit(request, "login:admin", LOGIN_RATE_LIMIT);
  if (limited) {
    return NextResponse.json(
      { error: "Too many login attempts. Please try again later." },
      { status: 429, headers: { "Retry-After": String(limited.retryAfterSeconds) } },
    );
  }

  const body = await request.json().catch(() => null);
  const email = typeof body?.email === "string" ? body.email.trim() : "";
  const password = typeof body?.password === "string" ? body.password : "";

  // Validate shape/bounds (keep email matching identical to before — no case change —
  // so existing admins are never locked out).
  if (!email || !password || email.length > 320 || password.length > 1024) {
    return NextResponse.json(
      { error: "Email and password are required" },
      { status: 400 },
    );
  }

  const admin = await prisma.admin.findUnique({ where: { email } });

  if (!admin || !(await bcrypt.compare(password, admin.passwordHash))) {
    return NextResponse.json(
      { error: "Invalid email or password" },
      { status: 401 },
    );
  }

  const token = await createAdminSession(admin.id, admin.buildingId);
  const cookieStore = await cookies();
  cookieStore.set(setSessionCookie(token));

  return NextResponse.json({ success: true, role: admin.role });
}
