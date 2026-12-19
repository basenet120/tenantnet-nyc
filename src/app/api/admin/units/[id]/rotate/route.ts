import { NextResponse } from "next/server";
import { randomBytes } from "crypto";
import { audited } from "@/lib/audit-log";
import { getSession, sessionBuildingId } from "@/lib/auth";
import { prisma } from "@/lib/db";

export async function POST(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await getSession();
  if (!session || session.type !== "admin") {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  // mgmt_rep cannot rotate QR codes
  if (session.role === "mgmt_rep") {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const { id } = await params;
  const buildingId = sessionBuildingId(session);

  // Verify unit belongs to building
  const unit = await prisma.unit.findUnique({ where: { id } });
  if (!unit || (buildingId && unit.buildingId !== buildingId)) {
    return NextResponse.json({ error: "Unit not found" }, { status: 404 });
  }

  const newToken = randomBytes(16).toString("hex");

  // A new code is for whoever lives in the unit now. The account the last tenant made goes
  // with the old code: their sessions, their username, address and password, any reset link
  // already sent to them, and their preferences. The unit's posts and comments stay.
  await audited(session, async (tx, record) => {
    // Which unit it was is for that unit and the tenant side's admins: a rotation says a
    // unit has no registered tenant for now, and units are not told that about each other.
    await record({ kind: "unit_qr_rotated", buildingId: unit.buildingId, unitId: id, subjectId: id, restricted: true, details: { unit: { unit: unit.label } } });
    await tx.session.deleteMany({ where: { unitId: id } });
    await tx.passwordResetToken.deleteMany({ where: { unitId: id } });
    await tx.unit.update({
      where: { id },
      data: {
        qrToken: newToken,
        qrTokenCreatedAt: new Date(),
        isRegistered: false,
        firstName: null,
        lastName: null,
        email: null,
        username: null,
        passwordHash: null,
        phone: null,
        language: "en",
        notifyNewPosts: true,
        notifyComments: true,
        notifyStatusChange: true,
        notifyBulletins: true,
      },
    });
  });

  return NextResponse.json({ qrToken: newToken });
}
