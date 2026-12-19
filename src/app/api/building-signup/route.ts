import { NextResponse } from "next/server";
import { Borough } from "@/generated/prisma/client";
import { afterResponse } from "@/lib/after-response";
import { EMAIL_PATTERN } from "@/lib/constants";
import { prisma } from "@/lib/db";
import { sendBuildingSignupConfirmation } from "@/lib/email";
import { enforceRateLimit, enforceRateLimitFor } from "@/lib/rate-limit";

// This form is open to the internet, stores what it is sent and emails the address it is
// given. Two limits: on the address the requests come from, and on the address the
// confirmation goes to, so the form cannot be used to flood one person's inbox from many places.
const SIGNUP_RATE_LIMIT = { limit: 5, windowMs: 60 * 60 * 1000 };
const CONFIRMATION_RATE_LIMIT = { limit: 3, windowMs: 24 * 60 * 60 * 1000 };

// Longest text accepted, in characters, and the largest building.
const SIGNUP_LIMITS = {
  address: 200,
  zip: 10,
  contactName: 100,
  contactEmail: 320,
  contactPhone: 30,
  message: 2_000,
  unitCount: 10_000,
};

const tooManyRequests = (retryAfterSeconds: number) =>
  NextResponse.json(
    { error: "Too many requests. Please try again later." },
    { status: 429, headers: { "Retry-After": String(retryAfterSeconds) } },
  );

/** One name for the spellings of one inbox: letter case, and a "+tag" before the @. */
const inbox = (email: string) => email.toLowerCase().replace(/\+[^@]*(?=@)/, "");

/** The value trimmed, "" if it was left out, or null if it is not text of at most `max` characters. */
function text(value: unknown, max: number): string | null {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string" || value.length > max) return null;
  return value.trim();
}

export async function POST(request: Request) {
  const limited = enforceRateLimit(request, "building-signup", SIGNUP_RATE_LIMIT);
  if (limited) return tooManyRequests(limited.retryAfterSeconds);

  const body = ((await request.json().catch(() => null)) ?? {}) as Record<string, unknown>;

  const address = text(body.address, SIGNUP_LIMITS.address);
  const zip = text(body.zip, SIGNUP_LIMITS.zip);
  const contactName = text(body.contactName, SIGNUP_LIMITS.contactName);
  const contactEmail = text(body.contactEmail, SIGNUP_LIMITS.contactEmail);
  const contactPhone = text(body.contactPhone, SIGNUP_LIMITS.contactPhone);
  const message = text(body.message, SIGNUP_LIMITS.message);

  if (address === null || zip === null || contactName === null || contactEmail === null || contactPhone === null || message === null) {
    return NextResponse.json({ error: "A field is too long" }, { status: 400 });
  }

  if (!address || !contactName || !contactEmail) {
    return NextResponse.json(
      { error: "Address, name, and email are required" },
      { status: 400 },
    );
  }

  if (!EMAIL_PATTERN.test(contactEmail)) {
    return NextResponse.json({ error: "Invalid email address" }, { status: 400 });
  }

  const borough = body.borough || null;
  if (borough !== null && !Object.values(Borough).includes(borough as Borough)) {
    return NextResponse.json({ error: "Invalid borough" }, { status: 400 });
  }

  const unitCount = body.unitCount ?? null;
  if (unitCount !== null && !(Number.isInteger(unitCount) && (unitCount as number) >= 1 && (unitCount as number) <= SIGNUP_LIMITS.unitCount)) {
    return NextResponse.json({ error: "Invalid number of units" }, { status: 400 });
  }

  const limitedForAddress = enforceRateLimitFor(inbox(contactEmail), "building-signup:confirmation", CONFIRMATION_RATE_LIMIT);
  if (limitedForAddress) return tooManyRequests(limitedForAddress.retryAfterSeconds);

  const signup = await prisma.buildingSignup.create({
    data: {
      address,
      borough: borough as Borough | null,
      zip: zip || null,
      contactName,
      contactEmail,
      contactPhone: contactPhone || null,
      unitCount: unitCount as number | null,
      message: message || null,
    },
  });

  // Send confirmation email once the response has gone out. Nobody has verified this
  // address, so the email carries nothing from the request.
  await afterResponse(() => sendBuildingSignupConfirmation(contactEmail));

  return NextResponse.json({ id: signup.id });
}
