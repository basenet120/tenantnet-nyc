import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { callerKey, enforceRateLimitFor } from "@/lib/rate-limit";
import { isMarkableStatus, markReport } from "@/lib/reports";

// Every mark adds a line to the report's timeline, which is never removed.
const MARK_RATE_LIMIT = { limit: 60, windowMs: 60 * 60 * 1000 };

/**
 * Marks a sent report: replied, resolved or unresolved, or "sent" to take a mark back. For
 * whoever may see the report (the unit that sent it, the tenant rep, a system admin inside
 * the building). Anyone else is told there is no such report, a management rep included.
 */
export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const body: unknown = await request.json().catch(() => null);
  const status = body !== null && typeof body === "object" ? (body as Record<string, unknown>).status : undefined;
  if (!isMarkableStatus(status)) {
    return NextResponse.json({ error: "Status must be replied, resolved, unresolved or sent" }, { status: 400 });
  }

  const limited = enforceRateLimitFor(callerKey(session), "mark-report", MARK_RATE_LIMIT);
  if (limited) {
    return NextResponse.json(
      { error: "Too many changes. Please try again later." },
      { status: 429, headers: { "Retry-After": String(limited.retryAfterSeconds) } },
    );
  }

  const { id } = await params;
  const marked = await markReport(session, id, status);
  if (!marked) {
    return NextResponse.json({ error: "Report not found" }, { status: 404 });
  }
  return NextResponse.json({ status: marked });
}
