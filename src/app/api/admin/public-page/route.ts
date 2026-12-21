import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { can } from "@/lib/permissions";
import { PUBLIC_PAGE_RATE_LIMIT, setPublicPage } from "@/lib/public-page";
import { callerKey, enforceRateLimitFor } from "@/lib/rate-limit";

/**
 * Opens or closes the public page of the building the caller is in: `{ open: boolean }`.
 * For whoever holds "public_page", which no role on the management side can.
 */
export async function PUT(request: Request) {
  const session = await getSession();
  if (!session || session.type !== "admin") {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (!can(session, "public_page")) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  // A system admin opens a building's page after entering it, never every building's.
  const { buildingId } = session;
  if (!buildingId) {
    return NextResponse.json({ error: "Enter a building first" }, { status: 400 });
  }

  const body: unknown = await request.json().catch(() => null);
  const open = body !== null && typeof body === "object" && "open" in body ? body.open : undefined;
  if (typeof open !== "boolean") {
    return NextResponse.json({ error: "Say whether the page is open: true or false" }, { status: 400 });
  }

  // Closing is never refused for having been busy: only opening is counted.
  const limited = open ? enforceRateLimitFor(callerKey(session), "public-page", PUBLIC_PAGE_RATE_LIMIT) : null;
  if (limited) {
    return NextResponse.json(
      { error: "Too many changes. Please try again later." },
      { status: 429, headers: { "Retry-After": String(limited.retryAfterSeconds) } },
    );
  }

  const result = await setPublicPage({ ...session, buildingId }, open);
  if (result === "too small") {
    return NextResponse.json({ error: "This building has too few apartments for a public page" }, { status: 409 });
  }
  return NextResponse.json(result);
}
