import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { getSession } from "@/lib/auth";
import { canViewPost } from "@/lib/post-filters";
import { CONTENT_LIMITS, IMAGE_LIMITS } from "@/lib/constants";
import { getEnglishContent, isSupportedLang } from "@/lib/i18n";
import { checkImageUrls } from "@/lib/uploads";

export async function POST(request: Request) {
  const session = await getSession();
  if (!session || (session.type !== "unit" && session.type !== "admin")) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const body = await request.json().catch(() => null);
  const { postId, content, imageUrls, language } = (body ?? {}) as Record<string, unknown>;

  if (typeof postId !== "string" || !postId || typeof content !== "string" || !content.trim()) {
    return NextResponse.json(
      { error: "Missing required fields: postId, content" },
      { status: 400 },
    );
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

  // A post the caller may not see (private, or in another building) is not found.
  if (!(await canViewPost(session, postId))) {
    return NextResponse.json({ error: "Post not found" }, { status: 404 });
  }

  const isAdmin = session.type === "admin";
  const lang = language ?? "en";

  const bodyContent = await getEnglishContent(content, lang);

  const comment = await prisma.comment.create({
    data: {
      postId,
      ...(isAdmin
        ? { adminId: session.adminId }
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

  return NextResponse.json({ id: comment.id });
}
