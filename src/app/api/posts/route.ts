import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { getSession, sessionBuildingId } from "@/lib/auth";
import { CONTENT_LIMITS, IMAGE_LIMITS } from "@/lib/constants";
import { PostStatus } from "@/generated/prisma/client";
import { sendPostForwardEmail } from "@/lib/email";
import { getEnglishContent, isSupportedLang } from "@/lib/i18n";
import { canViewPost } from "@/lib/post-filters";
import { callerKey, enforceRateLimitFor } from "@/lib/rate-limit";
import { checkImageUrls } from "@/lib/uploads";

// A post in another language is two calls to the translation model, and every post is
// something the whole building is shown.
const POST_RATE_LIMIT = { limit: 20, windowMs: 60 * 60 * 1000 };

export async function POST(request: Request) {
  const session = await getSession();
  if (!session || (session.type !== "unit" && session.type !== "admin")) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  // A management rep reads public posts and comments on them; it does not post. The
  // dashboard never offered them the button; this is the same rule, enforced.
  if (session.type === "admin" && session.role === "mgmt_rep") {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const buildingId = sessionBuildingId(session);
  if (!buildingId) {
    return NextResponse.json({ error: "No building context" }, { status: 400 });
  }

  const body = await request.json().catch(() => null);
  const { title, sectionId, content, imageUrls, visibility, language } = (body ?? {}) as Record<string, unknown>;

  if (
    typeof title !== "string" || !title.trim() ||
    typeof sectionId !== "string" || !sectionId ||
    typeof content !== "string" || !content.trim()
  ) {
    return NextResponse.json(
      { error: "Missing required fields: title, sectionId, content" },
      { status: 400 },
    );
  }

  if (title.length > CONTENT_LIMITS.postTitle) {
    return NextResponse.json(
      { error: `Title is too long. Maximum ${CONTENT_LIMITS.postTitle} characters` },
      { status: 400 },
    );
  }

  if (content.length > CONTENT_LIMITS.postBody) {
    return NextResponse.json(
      { error: `Post is too long. Maximum ${CONTENT_LIMITS.postBody} characters` },
      { status: 400 },
    );
  }

  // A misspelled "private" must not quietly publish the post to the whole building.
  if (visibility !== undefined && visibility !== "public" && visibility !== "private") {
    return NextResponse.json({ error: "Visibility must be public or private" }, { status: 400 });
  }

  if (language !== undefined && !isSupportedLang(language)) {
    return NextResponse.json({ error: "Unsupported language" }, { status: 400 });
  }

  const images = checkImageUrls(imageUrls, IMAGE_LIMITS.maxPerPost, "post");
  if (images.error !== undefined) {
    return NextResponse.json({ error: images.error }, { status: 400 });
  }

  const section = await prisma.section.findUnique({
    where: { id: sectionId },
  });

  if (!section || section.buildingId !== buildingId) {
    return NextResponse.json({ error: "Section not found" }, { status: 404 });
  }

  // Counted per unit or admin, once the post is known to be valid.
  const limited = enforceRateLimitFor(callerKey(session), "post", POST_RATE_LIMIT);
  if (limited) {
    return NextResponse.json(
      { error: "Too many posts. Please try again later." },
      { status: 429, headers: { "Retry-After": String(limited.retryAfterSeconds) } },
    );
  }

  const isAdmin = session.type === "admin";
  const lang = language ?? "en";

  // Translate title and body to English if not already English
  const titleContent = await getEnglishContent(title, lang);
  const bodyContent = await getEnglishContent(content, lang);

  const post = await prisma.post.create({
    data: {
      title: titleContent.original,
      titleEn: lang !== "en" ? titleContent.english : null,
      body: bodyContent.original,
      bodyEn: lang !== "en" ? bodyContent.english : null,
      language: lang,
      sectionId,
      buildingId,
      visibility: visibility === "private" ? "private" : "public",
      ...(isAdmin
        ? { adminId: session.adminId }
        : { unitId: session.unitId }),
      status: !isAdmin && section.hasIssueTracking ? PostStatus.reported : null,
      images:
        images.urls.length > 0
          ? { create: images.urls.map((url) => ({ url })) }
          : undefined,
    },
  });

  // Auto-forward to admins who have it enabled and may see this post (fire-and-forget).
  // The email carries the title, so a private post is never forwarded to a management rep.
  prisma.admin.findMany({
    where: {
      buildingId,
      autoForwardPosts: true,
    },
    select: { email: true, role: true, buildingId: true, autoForwardSections: true },
  }).then(async (admins) => {
    const subscribed = admins.filter((admin) => {
      const forwardSections = admin.autoForwardSections as string[];
      return forwardSections.length === 0 || forwardSections.includes(sectionId);
    });
    const maySee = await Promise.all(
      subscribed.map((admin) => canViewPost({ type: "admin", role: admin.role, buildingId: admin.buildingId }, post.id)),
    );
    subscribed.forEach((admin, i) => {
      if (maySee[i]) sendPostForwardEmail(admin.email, post.title, section.name, buildingId);
    });
  }).catch(() => {});

  return NextResponse.json({ id: post.id });
}
