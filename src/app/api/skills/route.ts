import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { SKILL_RATE_LIMIT, readSkillInput } from "@/lib/mutual-aid";
import { callerKey, enforceRateLimitFor } from "@/lib/rate-limit";

// A unit's own entry in the skills directory. Opt-in: a unit has no entry until it saves
// one here, and removes it here. The unit and the building are the session's; nothing in a
// request names them. An admin has no unit and lists nothing. Nobody is emailed.

const ONLY_A_UNIT = "Only a unit has an entry in the skills directory.";

/** Adds the entry of the caller's unit, or replaces it. */
export async function PUT(request: Request) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (session.type !== "unit") {
    return NextResponse.json({ error: ONLY_A_UNIT }, { status: 403 });
  }

  const input = readSkillInput(await request.json().catch(() => null));
  if ("refusal" in input) return input.refusal;

  const limited = enforceRateLimitFor(callerKey(session), "skills", SKILL_RATE_LIMIT);
  if (limited) {
    return NextResponse.json(
      { error: "Too many changes. Please try again later." },
      { status: 429, headers: { "Retry-After": String(limited.retryAfterSeconds) } },
    );
  }

  // The entry is the household's: stored with when the unit's door code was issued, which
  // a rotation changes. A row the household before left behind is replaced, not added to.
  const { unitId, buildingId } = session;
  const unit = await prisma.unit.findUniqueOrThrow({ where: { id: unitId }, select: { qrTokenCreatedAt: true } });
  const entry = { ...input, buildingId, ownerSince: unit.qrTokenCreatedAt };
  await prisma.skillListing.upsert({ where: { unitId }, create: { ...entry, unitId }, update: entry });

  return NextResponse.json(input);
}

/** Removes the entry of the caller's unit, and anything a household before it left there. */
export async function DELETE() {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (session.type !== "unit") {
    return NextResponse.json({ error: ONLY_A_UNIT }, { status: 403 });
  }

  await prisma.skillListing.deleteMany({ where: { unitId: session.unitId } });

  return NextResponse.json({ ok: true });
}
