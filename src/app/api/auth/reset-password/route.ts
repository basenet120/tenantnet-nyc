import { NextResponse } from "next/server";
import { passwordProblem } from "@/lib/account-input";
import { resetPassword } from "@/lib/password-reset";
import { enforceRateLimit } from "@/lib/rate-limit";

const RESET_RATE_LIMIT = { limit: 10, windowMs: 15 * 60 * 1000 };

export async function POST(request: Request) {
  const limited = enforceRateLimit(request, "reset-password", RESET_RATE_LIMIT);
  if (limited) {
    return NextResponse.json(
      { error: "Too many attempts. Please try again later." },
      { status: 429, headers: { "Retry-After": String(limited.retryAfterSeconds) } },
    );
  }

  const body = await request.json().catch(() => null);
  const token = typeof body?.token === "string" ? body.token : "";
  const password = typeof body?.password === "string" ? body.password : "";

  // Checked before the link is touched: a password that is too short does not use it up.
  const problem = passwordProblem(password);
  if (problem) {
    return NextResponse.json({ error: problem, code: "invalid_password" }, { status: 400 });
  }

  // One answer for a link that is wrong, expired or already used.
  const account = /^[0-9a-f]{64}$/.test(token) ? await resetPassword(token, password) : null;
  if (!account) {
    return NextResponse.json({ error: "This reset link is invalid or has expired.", code: "invalid_link" }, { status: 400 });
  }

  // Nobody is signed in here: the new password is used on the sign-in page. `account` tells
  // the page which sign-in page that is.
  return NextResponse.json({ success: true, account });
}
