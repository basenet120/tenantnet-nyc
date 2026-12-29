import { after, NextResponse } from "next/server";
import { normalizeEmail } from "@/lib/account-input";
import { sendPasswordResetLinks } from "@/lib/password-reset";
import { enforceRateLimit, enforceRateLimitFor } from "@/lib/rate-limit";

// This form is open to the internet and makes the site send email. Two limits: on the
// address the requests come from, and on the account asked about, so that one inbox cannot
// be flooded from many places.
const CLIENT_RATE_LIMIT = { limit: 5, windowMs: 15 * 60 * 1000 };
const ACCOUNT_RATE_LIMIT = { limit: 3, windowMs: 60 * 60 * 1000 };

export async function POST(request: Request) {
  const limited = enforceRateLimit(request, "forgot-password", CLIENT_RATE_LIMIT);
  if (limited) {
    return NextResponse.json(
      { error: "Too many requests. Please try again later." },
      { status: 429, headers: { "Retry-After": String(limited.retryAfterSeconds) } },
    );
  }

  const body = await request.json().catch(() => null);
  const email = normalizeEmail(body?.email);
  if (!email) {
    return NextResponse.json({ error: "Enter a valid email address" }, { status: 400 });
  }

  // Counted for every address asked about, with or without an account, and never reported:
  // past the limit the answer below is the same and no email goes out.
  const heldBack = enforceRateLimitFor(email, "forgot-password:account", ACCOUNT_RATE_LIMIT);

  // The account is looked up and the link sent once the response has gone out. Neither what
  // this request answers nor how long it takes depends on whether the address has an account.
  if (!heldBack) {
    after(() => sendPasswordResetLinks(email));
  }

  return NextResponse.json({ success: true });
}
