import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { CONTENT_LIMITS } from "@/lib/constants";
import { prisma } from "@/lib/db";
import { translateCached, isSupportedLang } from "@/lib/i18n";
import { postVisibilityWhere, type PostViewer } from "@/lib/post-filters";
import { callerKey, enforceRateLimitFor } from "@/lib/rate-limit";

// The first visit to a long section asks for two translations per post; after that the
// browser keeps them. Beyond this the text simply stays in English until the next visit.
const TRANSLATE_RATE_LIMIT = { limit: 300, windowMs: 5 * 60 * 1000 };

// The English version of a post written in another language can be several times longer
// than the post, so the cap sits above the limit on new posts. It exists for posts stored
// before there was a limit.
const MAX_TRANSLATED_CHARS = 4 * CONTENT_LIMITS.postBody;

const SOURCE_TYPES = ["post_title", "post_body", "comment_body"] as const;
type SourceType = (typeof SOURCE_TYPES)[number];

/**
 * The English text of the post or comment `sourceId` names, or null unless the caller may
 * see it. The text always comes from the database, the same fields the pages display.
 * Text sent to this route is never translated, and a caller cannot ask about a post they
 * were not shown. What can be translated is what has been posted, and posting is limited
 * per caller in /api/posts and /api/comments.
 */
async function sourceText(viewer: PostViewer, sourceType: SourceType, sourceId: string): Promise<string | null> {
  if (sourceType === "comment_body") {
    const comment = await prisma.comment.findFirst({
      where: { id: sourceId, post: postVisibilityWhere(viewer) },
      select: { body: true, bodyEn: true },
    });
    return comment && (comment.bodyEn || comment.body);
  }
  const post = await prisma.post.findFirst({
    where: { AND: [{ id: sourceId }, postVisibilityWhere(viewer)] },
    select: { title: true, titleEn: true, body: true, bodyEn: true },
  });
  if (!post) return null;
  return sourceType === "post_title" ? post.titleEn || post.title : post.bodyEn || post.body;
}

export async function POST(request: Request) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const limited = enforceRateLimitFor(callerKey(session), "translate", TRANSLATE_RATE_LIMIT);
  if (limited) {
    return NextResponse.json(
      { error: "Too many translation requests. Please try again later." },
      { status: 429, headers: { "Retry-After": String(limited.retryAfterSeconds) } },
    );
  }

  const body = await request.json().catch(() => null);
  const { toLang, sourceType, sourceId } = (body ?? {}) as Record<string, unknown>;

  if (typeof sourceId !== "string" || !sourceId || !SOURCE_TYPES.includes(sourceType as SourceType)) {
    return NextResponse.json({ error: "Missing fields" }, { status: 400 });
  }

  if (!isSupportedLang(toLang)) {
    return NextResponse.json({ error: "Unsupported language" }, { status: 400 });
  }

  const text = await sourceText(session, sourceType as SourceType, sourceId);
  if (text === null) {
    return NextResponse.json({ error: "Source not found" }, { status: 404 });
  }

  if (toLang === "en") {
    return NextResponse.json({ translated: text });
  }

  if (text.length > MAX_TRANSLATED_CHARS) {
    return NextResponse.json({ error: "Text is too long to translate" }, { status: 413 });
  }

  const translated = await translateCached(text, toLang, sourceType as SourceType, sourceId);
  return NextResponse.json({ translated });
}
