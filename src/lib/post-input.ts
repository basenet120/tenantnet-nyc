import { NextResponse } from "next/server";
import { PostStatus, type PostVisibility } from "@/generated/prisma/client";
import type { SessionData } from "./auth";
import { CONTENT_LIMITS, IMAGE_LIMITS } from "./constants";
import { prisma } from "./db";
import { getEnglishContent, isSupportedLang } from "./i18n";
import { can } from "./permissions";
import { sectionVisibilityWhere } from "./post-filters";
import { checkImageUrls } from "./uploads";

// What POST /api/posts and PUT /api/posts/[id] are sent, checked once for both: a post is
// written, and a draft is changed or posted, under the same rules.

type Session = NonNullable<SessionData>;

/** The four levels of a post, in the order the form offers them. */
const POST_LEVELS = ["building", "admin_only", "units", "draft"] as const satisfies readonly PostVisibility[];

// More ids than this is not a list of units of one building. Checked before any is looked up.
const MAX_NAMED_UNITS = 500;

/**
 * The levels `session` may post at. A unit: all four. An admin whose role holds "post": the
 * whole building, and with "read_rep_posts" as well, the tenant side's admins: nobody
 * writes at a level it could not read. The tenant rep and a system admin hold both. An
 * admin's post is attributed to a role, so "its author alone" and "the units its author
 * names" are levels for units: postVisibilityWhere() shows no admin a draft or a post to
 * named units. No role on the management side can hold "post": it posts nothing.
 */
export function postLevelsFor(session: Session): PostVisibility[] {
  if (session.type === "unit") return [...POST_LEVELS];
  if (!can(session, "post")) return [];
  return can(session, "read_rep_posts") ? ["building", "admin_only"] : ["building"];
}

export type PostInput = {
  title: string;
  content: string;
  language: string;
  section: { id: string; hasIssueTracking: boolean; mutualAid: boolean };
  visibility: PostVisibility;
  /** The units named, each once and never the author's own. Empty unless the level is "units". */
  recipientUnitIds: string[];
  imageUrls: string[];
};

const refuse = (error: string, status = 400) => ({ refusal: NextResponse.json({ error }, { status }) });

/**
 * Checks the body of a request that writes a post for `session`, in `buildingId`. Gives the
 * post as it may be stored, or the answer to refuse with. Nothing has been written yet.
 */
export async function readPostInput(session: Session, buildingId: string, body: unknown): Promise<PostInput | { refusal: NextResponse }> {
  const { title, sectionId, content, imageUrls, visibility = "building", recipientUnitIds, language = "en" } = (body ?? {}) as Record<string, unknown>;

  if (
    typeof title !== "string" || !title.trim() ||
    typeof sectionId !== "string" || !sectionId ||
    typeof content !== "string" || !content.trim()
  ) {
    return refuse("Missing required fields: title, sectionId, content");
  }

  // Postgres cannot store a NUL character in text, or look one up.
  if ([title, sectionId, content].some((text) => text.includes("\0"))) {
    return refuse("Text cannot contain a NUL character");
  }

  if (title.length > CONTENT_LIMITS.postTitle) {
    return refuse(`Title is too long. Maximum ${CONTENT_LIMITS.postTitle} characters`);
  }

  if (content.length > CONTENT_LIMITS.postBody) {
    return refuse(`Post is too long. Maximum ${CONTENT_LIMITS.postBody} characters`);
  }

  // One of the levels this caller may post at. A misspelled level must not quietly open
  // the post to the whole building.
  const allowed = postLevelsFor(session);
  const level = allowed.find((known) => known === visibility);
  if (!level) {
    return refuse(`Visibility must be one of: ${allowed.join(", ")}`);
  }

  // Named units belong to one level. With any other, a list of them means the sender and
  // this route disagree about who the post is for: refused, not guessed.
  let named: string[] = [];
  if (level === "units") {
    if (
      !Array.isArray(recipientUnitIds) ||
      recipientUnitIds.length > MAX_NAMED_UNITS ||
      recipientUnitIds.some((id) => typeof id !== "string" || !id || id.includes("\0"))
    ) {
      return refuse("Name the units this post is for, as a list of their ids");
    }
    const own = session.type === "unit" ? session.unitId : null;
    named = [...new Set(recipientUnitIds as string[])].filter((id) => id !== own);
    if (named.length === 0) {
      return refuse("Name at least one unit other than your own");
    }
  } else if (recipientUnitIds !== undefined) {
    return refuse("Units can only be named on a post whose visibility is units");
  }

  if (!isSupportedLang(language)) {
    return refuse("Unsupported language");
  }

  const images = checkImageUrls(imageUrls, IMAGE_LIMITS.maxPerPost, "post");
  if (images.error !== undefined) {
    return refuse(images.error);
  }

  // A section of another building, and one this caller is not shown, are not found.
  const section = await prisma.section.findFirst({
    where: { AND: [{ id: sectionId, buildingId }, sectionVisibilityWhere(session)] },
    select: { id: true, hasIssueTracking: true, mutualAid: true },
  });
  if (!section) {
    return refuse("Section not found", 404);
  }

  // Every unit of the building may be named, registered or not: which units have registered
  // is not something one unit is told about another. A unit of another building is answered
  // like one that does not exist.
  if (named.length > 0) {
    const found = await prisma.unit.count({ where: { id: { in: named }, buildingId } });
    if (found !== named.length) {
      return refuse("Unit not found", 404);
    }
  }

  return { title, content, language, section, visibility: level, recipientUnitIds: named, imageUrls: images.urls };
}

/**
 * The columns of a post as `input` has them, with the English version of a post written in
 * another language. A status is the issue tracker's, and the tracker is kept by the admins:
 * a unit's post has one where an admin can open it. A draft has none until it is posted,
 * and a post to named units never has one, because nobody could ever acknowledge it. A
 * post in a mutual-aid section never has one either: an offer or a request between
 * neighbours is not an issue for anyone to acknowledge or fix.
 */
export async function postColumns(session: Session, input: PostInput) {
  const title = await getEnglishContent(input.title, input.language);
  const body = await getEnglishContent(input.content, input.language);
  const tracked = input.visibility === "building" || input.visibility === "admin_only";
  const isIssue = tracked && session.type === "unit" && input.section.hasIssueTracking && !input.section.mutualAid;
  return {
    title: title.original,
    titleEn: input.language !== "en" ? title.english : null,
    body: body.original,
    bodyEn: input.language !== "en" ? body.english : null,
    language: input.language,
    sectionId: input.section.id,
    visibility: input.visibility,
    status: isIssue ? PostStatus.reported : null,
  };
}
