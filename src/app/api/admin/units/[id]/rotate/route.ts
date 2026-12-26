import { NextResponse } from "next/server";
import { randomBytes } from "crypto";
import { afterResponse } from "@/lib/after-response";
import { audited } from "@/lib/audit-log";
import { getSession, nextAccountStart, sessionBuildingId } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { endMessages } from "@/lib/messages";
import { can } from "@/lib/permissions";
import { clearAbandonedDocuments } from "@/lib/vault";

// The texts of a post that /api/translate keeps translations of.
const POST_TEXTS = ["post_title", "post_body"];

/**
 * Replaces a unit's door code, which ends the account of the household that had it.
 *
 * What that account alone could read does not pass to whoever registers the unit next. The
 * rules see to it: a unit is shown what is its account's from `since`, the date this route
 * sets (postVisibilityWhere, reportVisibilityWhere, readAuditLog, vaultWhere). What other
 * people could read stays as it was for them: the tenant rep keeps the unit's posts for
 * the tenant rep only and its reports, the units a post was shared with keep it, and a
 * post for the whole building stays one, under the unit's label.
 */
export async function POST(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await getSession();
  if (!session || session.type !== "admin") {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  // Only a role that holds "door_codes" replaces one: never the management side.
  if (!can(session, "door_codes")) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const { id } = await params;
  const buildingId = sessionBuildingId(session);

  // The unit is one of the building the session is in. A system admin who has entered none
  // finds no unit: the answer carries the new door code, and entering a building is recorded.
  const unit = await prisma.unit.findUnique({ where: { id } });
  if (!unit || unit.buildingId !== buildingId) {
    return NextResponse.json({ error: "Unit not found" }, { status: 404 });
  }

  const newToken = randomBytes(16).toString("hex");

  // A new code is for whoever lives in the unit now. The account the last tenant made goes
  // with the old code: their sessions, their username, address and password, any reset link
  // already sent to them, and their preferences. The unit's posts and comments stay, except
  // its drafts.
  await audited(session, async (tx, record) => {
    await tx.session.deleteMany({ where: { unitId: id } });
    await tx.passwordResetToken.deleteMany({ where: { unitId: id } });
    // What the last household listed in the skills directory. It is shown to nobody from
    // the moment the code changes (src/lib/mutual-aid.ts); this removes its words as well.
    await tx.skillListing.deleteMany({ where: { unitId: id } });

    // A draft was never anyone's but that account's, so nobody is left who may read it. It
    // goes with the translations made of it, as when its author deletes it. Nothing is
    // recorded about it: no admin is ever told that a unit has a draft.
    const drafts = (await tx.post.findMany({ where: { unitId: id, visibility: "draft" }, select: { id: true } })).map((draft) => draft.id);
    await tx.post.deleteMany({ where: { id: { in: drafts } } });
    await tx.translation.deleteMany({ where: { sourceId: { in: drafts }, sourceType: { in: POST_TEXTS } } });

    await tx.unit.update({
      where: { id },
      data: {
        qrToken: newToken,
        qrTokenCreatedAt: await nextAccountStart(tx, id),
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

    // Its messages: the browsers it read them in, and every copy those had. Whoever it wrote
    // to keeps theirs, and can write to that account no more. Nothing is recorded about it:
    // no admin is ever told that a unit writes messages.
    await endMessages(tx, { unitId: id });

    // Which unit it was is for that unit and the tenant side's admins: a rotation says a
    // unit has no registered tenant for now, and units are not told that about each other.
    // Recorded last, so that it is dated in the new account's time: the household that
    // registers next is told that its unit's code was replaced, and of nothing recorded
    // for the household before it.
    await record({ kind: "unit_qr_rotated", buildingId: unit.buildingId, unitId: id, subjectId: id, restricted: true, details: { unit: { unit: unit.label } } });
  });

  // The account that went with the old code had documents in the vault. They are already
  // out of everyone's reach (src/lib/vault.ts); this deletes their files now.
  await afterResponse(clearAbandonedDocuments);

  return NextResponse.json({ qrToken: newToken });
}
