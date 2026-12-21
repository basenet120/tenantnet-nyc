import { NextResponse } from "next/server";
import { afterResponse } from "@/lib/after-response";
import { getSession, type SessionData } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { notifyNewPost } from "@/lib/notifications";
import { postVisibilityWhere } from "@/lib/post-filters";
import { postColumns, postLevelsFor, readPostInput } from "@/lib/post-input";
import { callerKey, enforceRateLimitFor } from "@/lib/rate-limit";

// A draft belongs to the unit that wrote it: that unit changes it, posts it or deletes it
// here, and nobody else is told it exists. Once posted, a post is a record: its text, its
// section and its level stay as they were posted, and this route answers 409 for it.

// Saving a draft written in another language is two calls to the translation model.
const DRAFT_RATE_LIMIT = { limit: 60, windowMs: 60 * 60 * 1000 };

// The texts of a post that /api/translate keeps translations of.
const POST_TEXTS = ["post_title", "post_body"];

type UnitSession = Extract<NonNullable<SessionData>, { type: "unit" }>;

const notFound = () => NextResponse.json({ error: "Post not found" }, { status: 404 });
const notADraft = () => NextResponse.json({ error: "Only a draft can be changed or deleted. A post stays as it was posted." }, { status: 409 });

/** The unit that is asking, or the answer for a caller who is not one. */
async function callingUnit(): Promise<UnitSession | NextResponse> {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (session.type === "unit") return session;
  // An admin whose role does not post (a management rep) is refused as by POST /api/posts.
  // The other admins post, but never have a draft: only a unit does, and no admin is told
  // that the id names one.
  return postLevelsFor(session).length === 0 ? NextResponse.json({ error: "Forbidden" }, { status: 403 }) : notFound();
}

/** The level of the unit's own post `id`, or null: a post it did not write is not found. */
async function levelOfOwnPost(unit: UnitSession, id: string) {
  // Postgres cannot look up a NUL character.
  if (!id || id.includes("\0")) return null;
  const post = await prisma.post.findFirst({
    where: { AND: [{ id, unitId: unit.unitId }, postVisibilityWhere(unit)] },
    select: { visibility: true },
  });
  return post?.visibility ?? null;
}

/** Replaces a draft with what is sent. Sent with any level but "draft", it is posted. */
export async function PUT(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const unit = await callingUnit();
  if (unit instanceof NextResponse) return unit;

  const { id } = await params;
  const level = await levelOfOwnPost(unit, id);
  if (!level) return notFound();
  if (level !== "draft") return notADraft();

  const input = await readPostInput(unit, unit.buildingId, await request.json().catch(() => null));
  if ("refusal" in input) return input.refusal;

  // Counted per unit, once the change is known to be valid.
  const limited = enforceRateLimitFor(callerKey(unit), "post-edit", DRAFT_RATE_LIMIT);
  if (limited) {
    return NextResponse.json(
      { error: "Too many changes. Please try again later." },
      { status: 429, headers: { "Retry-After": String(limited.retryAfterSeconds) } },
    );
  }

  const columns = await postColumns(unit, input);
  const posting = input.visibility !== "draft";

  const saved = await prisma.$transaction(async (tx) => {
    // Still a draft and still this unit's: of two requests that post it at the same
    // moment, the second finds it posted and changes nothing.
    const { count } = await tx.post.updateMany({
      where: { id, unitId: unit.unitId, visibility: "draft" },
      // Nobody could read it before now, so it is dated from now: a post cannot be backdated.
      data: { ...columns, ...(posting && { createdAt: new Date() }) },
    });
    if (count === 0) return false;

    await tx.image.deleteMany({ where: { postId: id } });
    await tx.image.createMany({ data: input.imageUrls.map((url) => ({ postId: id, url })) });
    await tx.postRecipient.deleteMany({ where: { postId: id } });
    await tx.postRecipient.createMany({ data: input.recipientUnitIds.map((unitId) => ({ postId: id, unitId })) });
    // The translations made of the text as it was.
    await tx.translation.deleteMany({ where: { sourceId: id, sourceType: { in: POST_TEXTS } } });
    return true;
  });
  if (!saved) return notADraft();

  // Posted: the emails a new post sends, to those who may now see it.
  if (posting) {
    await afterResponse(() => notifyNewPost(id));
  }

  return NextResponse.json({ id });
}

/** Deletes a draft, with its photos and the translations made of it. */
export async function DELETE(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const unit = await callingUnit();
  if (unit instanceof NextResponse) return unit;

  const { id } = await params;
  const level = await levelOfOwnPost(unit, id);
  if (!level) return notFound();
  if (level !== "draft") return notADraft();

  const deleted = await prisma.$transaction(async (tx) => {
    const { count } = await tx.post.deleteMany({ where: { id, unitId: unit.unitId, visibility: "draft" } });
    if (count > 0) await tx.translation.deleteMany({ where: { sourceId: id, sourceType: { in: POST_TEXTS } } });
    return count > 0;
  });
  if (!deleted) return notADraft();

  return NextResponse.json({ success: true });
}
