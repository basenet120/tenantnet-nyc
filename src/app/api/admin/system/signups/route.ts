import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { audited } from "@/lib/audit-log";
import { getSession } from "@/lib/auth";
import { can } from "@/lib/permissions";

// What a signup request can be marked as: the three the page knows and words.
const STATUSES = ["pending", "approved", "rejected"];

export async function GET() {
  const session = await getSession();
  if (!session || session.type !== "admin" || !can(session, "manage_buildings")) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const signups = await prisma.buildingSignup.findMany({
    orderBy: { createdAt: "desc" },
  });

  return NextResponse.json(signups);
}

export async function PATCH(request: Request) {
  const session = await getSession();
  if (!session || session.type !== "admin" || !can(session, "manage_buildings")) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const body: unknown = await request.json().catch(() => null);
  const { id, status } = (body !== null && typeof body === "object" ? body : {}) as Record<string, unknown>;

  // Postgres cannot look up a NUL character.
  if (typeof id !== "string" || !id || id.includes("\0") || typeof status !== "string" || !status) {
    return NextResponse.json({ error: "id and status are required" }, { status: 400 });
  }
  if (!STATUSES.includes(status)) {
    return NextResponse.json({ error: "No such status" }, { status: 400 });
  }

  const signup = await audited(session, async (tx, record) => {
    const before = await tx.buildingSignup.findUnique({ where: { id }, select: { status: true } });
    if (!before) return null;
    const signup = await tx.buildingSignup.update({
      where: { id },
      data: { status },
    });
    // A signup request is in no building, and neither is its entry. The entry holds the
    // two statuses and nothing about whoever asked.
    if (before.status !== signup.status) {
      await record({ kind: "signup_status_changed", buildingId: null, subjectId: id, details: { from: { code: before.status }, to: { code: signup.status } } });
    }
    return signup;
  });

  if (!signup) {
    return NextResponse.json({ error: "Signup request not found" }, { status: 404 });
  }
  return NextResponse.json(signup);
}
