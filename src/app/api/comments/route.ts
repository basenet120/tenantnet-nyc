import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { afterResponse } from "@/lib/after-response";
import { getSession } from "@/lib/auth";
import { postVisibilityWhere } from "@/lib/post-filters";
import { CONTENT_LIMITS, IMAGE_LIMITS } from "@/lib/constants";
import { getEnglishContent, isSupportedLang } from "@/lib/i18n";
import { notifyNewComment } from "@/lib/notifications";
import { can } from "@/lib/permissions";
import { callerKey, enforceRateLimitFor } from "@/lib/rate-limit";
import { signature } from "@/lib/roles";
import { checkImageUrls } from "@/lib/uploads";

// A comment in another language is a call to the translation model, and a flood of
// comments buries a thread.
const COMMENT_RATE_LIMIT = { limit: 60, windowMs: 60 * 60 * 1000 };

export async function POST(request: Request) {
  const session = await getSession();
  if (!session || (session.type !== "unit" && session.type !== "admin")) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  // An admin comments with a role that holds "comment": the tenant rep's and the management
  // rep's both do. A role defined to read and nothing more does not.
  if (session.type === "admin" && !can(session, "comment")) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const body = await request.json().catch(() => null);
  const { postId, content, imageUrls, language } = (body ?? {}) as Record<string, unknown>;

  if (typeof postId !== "string" || !postId || typeof content !== "string" || !content.trim()) {
    return NextResponse.json(
      { error: "Missing required fields: postId, content" },
      { status: 400 },
    );
  }

  // Postgres cannot store a NUL character in text, or look one up.
  if (postId.includes("\0") || content.includes("\0")) {
    return NextResponse.json({ error: "Text cannot contain a NUL character" }, { status: 400 });
  }

  if (content.length > CONTENT_LIMITS.commentBody) {
    return NextResponse.json(
      { error: `Comment is too long. Maximum ${CONTENT_LIMITS.commentBody} characters` },
      { status: 400 },
    );
  }

  if (language !== undefined && !isSupportedLang(language)) {
    return NextResponse.json({ error: "Unsupported language" }, { status: 400 });
  }

  const images = checkImageUrls(imageUrls, IMAGE_LIMITS.maxPerComment, "comment");
  if (images.error !== undefined) {
    return NextResponse.json({ error: images.error }, { status: 400 });
  }

  // A post the caller may not see (not for them, or in another building) is not found.
  const post = await prisma.post.findFirst({
    where: { AND: [{ id: postId }, postVisibilityWhere(session)] },
    select: { visibility: true },
  });
  if (!post) {
    return NextResponse.json({ error: "Post not found" }, { status: 404 });
  }

  // Only its author sees a draft, and a comment is something said to someone.
  if (post.visibility === "draft") {
    return NextResponse.json({ error: "A draft takes no comments until it is posted" }, { status: 409 });
  }

  // Counted per unit or admin, once the comment is known to be valid.
  const limited = enforceRateLimitFor(callerKey(session), "comment", COMMENT_RATE_LIMIT);
  if (limited) {
    return NextResponse.json(
      { error: "Too many comments. Please try again later." },
      { status: 429, headers: { "Retry-After": String(limited.retryAfterSeconds) } },
    );
  }

  const isAdmin = session.type === "admin";
  const lang = language ?? "en";

  const bodyContent = await getEnglishContent(content, lang);

  const comment = await prisma.comment.create({
    data: {
      postId,
      // An admin's comment is signed with the role it is written in.
      ...(isAdmin
        ? { adminId: session.adminId, ...signature(session) }
        : { unitId: session.unitId }),
      body: bodyContent.original,
      bodyEn: lang !== "en" ? bodyContent.english : null,
      language: lang,
      images:
        images.urls.length > 0
          ? { create: images.urls.map((url) => ({ url })) }
          : undefined,
    },
  });

  // An email to the unit that wrote the post, if it asked for one.
  await afterResponse(() => notifyNewComment(comment.id));

  return NextResponse.json({ id: comment.id });
}
