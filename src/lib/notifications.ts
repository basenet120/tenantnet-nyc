import type { PostStatus, Prisma } from "@/generated/prisma/client";
import { EMAIL_PATTERN } from "./constants";
import { prisma } from "./db";
import {
  sendBulletinNotification,
  sendCommentNotification,
  sendNewPostNotification,
  sendPostForwardEmail,
  sendStatusChangeNotification,
} from "./email";
import { viewerFor } from "./permissions";
import { canViewPost } from "./post-filters";
import { roleInEnglish } from "./role-wording";
import { membersOf } from "./roles";
import { getSiteUrl } from "./site-url";

// Who is emailed when something happens to a post. Three rules hold for every email here:
//
// - Each recipient is put to canViewPost(): nobody is told of a post, not even that it
//   exists, unless they could open it on the site. An admin-only post therefore reaches its
//   author and the tenant rep, a post to named units reaches those units and no admin, and
//   neither ever reaches another unit or a management rep. A draft reaches nobody.
// - Nobody is emailed about what they did themselves, at any account: a tenant rep who lives
//   in the building has a unit and an admin account under one address.
// - An email carries the post's title and a link, never the text of a post or a comment.
//
// Every function catches its own errors: an email that fails must not fail the request
// that caused it.

/** Where a post is read, on whichever site this is served from. */
export function postUrl(postId: string): string {
  return `${getSiteUrl()}/post/${postId}`;
}

// Admins are named in emails by role, never by name or address: the role the post or the
// comment was signed with when it was written.
type Author = { unit: { label: string } | null; adminId: string | null; authorRole: string | null; authorSide: "tenant" | "management" | null };

function authorLabel(author: Author): string {
  if (author.unit) return `Unit ${author.unit.label}`;
  return author.adminId ? roleInEnglish(author.authorRole ?? "", author.authorSide) : "Building Admin";
}

type Address = string | null | undefined;

/**
 * The addresses to write to, each once, without those in `except`. Anything that is not one
 * plain address is left out.
 */
function addresses(recipients: { email: string | null }[], except: Address[]): string[] {
  const skip = new Set(except.map((email) => email?.trim().toLowerCase()));
  const valid = recipients.map(({ email }) => email?.trim() ?? "").filter((email) => EMAIL_PATTERN.test(email));
  const byAddress = new Map(valid.map((email) => [email.toLowerCase(), email]));
  return [...byAddress].filter(([key]) => !skip.has(key)).map(([, email]) => email);
}

type UnitToggle = "notifyNewPosts" | "notifyComments" | "notifyStatusChange" | "notifyBulletins";

/**
 * The addresses of the units that are told about `post`: registered, with `toggle` on,
 * matching `which`, and able to see the post. `except` is whoever did the thing.
 */
async function unitAddresses(
  post: { id: string; buildingId: string },
  toggle: UnitToggle,
  which: Prisma.UnitWhereInput,
  except: Address[],
): Promise<string[]> {
  const units = await prisma.unit.findMany({
    where: { AND: [{ buildingId: post.buildingId, isRegistered: true, email: { not: null }, [toggle]: true }, which] },
    select: { id: true, buildingId: true, email: true, qrTokenCreatedAt: true },
  });
  // Each unit as it is now: the household that registered it under its present door code.
  // The one before it may have written the post, or been named on it; this one is told
  // only of what it could open itself.
  const maySee = await Promise.all(
    units.map((unit) => canViewPost({ type: "unit", unitId: unit.id, buildingId: unit.buildingId, since: unit.qrTokenCreatedAt }, post.id)),
  );
  return addresses(units.filter((_, i) => maySee[i]), except);
}

/**
 * The addresses of the admins `post` is forwarded to: those with a role in its building
 * who turned forwarding on there, for this section or for all of them, and who may see the
 * post with that role. The switch is the membership's: an account with a role in two
 * buildings chooses for each. A system admin belongs to no building and is forwarded nothing.
 */
async function forwardAddresses(post: { id: string; buildingId: string; sectionId: string }, except: Address[]): Promise<string[]> {
  const settings = await prisma.adminMembership.findMany({
    where: { buildingId: post.buildingId, autoForwardPosts: true },
    select: { id: true, autoForwardSections: true },
  });
  const chosen = new Map(settings.map((membership) => [membership.id, Array.isArray(membership.autoForwardSections) ? membership.autoForwardSections : []]));
  const subscribed = (await membersOf(post.buildingId)).filter((member) => {
    const sections = chosen.get(member.id);
    return sections !== undefined && (sections.length === 0 || sections.includes(post.sectionId));
  });
  const maySee = await Promise.all(subscribed.map((member) => canViewPost(viewerFor(member.role, post.buildingId), post.id)));
  return addresses(subscribed.filter((_, i) => maySee[i]), except);
}

/**
 * A post was created. A tenant's post goes to the units with "new posts" on; an admin's is a
 * bulletin and goes to the units with "bulletins" on. Either is forwarded to the admins who asked.
 */
export async function notifyNewPost(postId: string): Promise<void> {
  try {
    const post = await prisma.post.findUnique({
      where: { id: postId },
      select: {
        id: true,
        title: true,
        buildingId: true,
        sectionId: true,
        adminId: true,
        authorRole: true,
        authorSide: true,
        visibility: true,
        section: { select: { name: true } },
        unit: { select: { label: true, email: true } },
        admin: { select: { email: true } },
      },
    });
    if (!post) return;

    const url = postUrl(post.id);
    const author = post.unit?.email ?? post.admin?.email;
    const isBulletin = post.adminId !== null;
    const units = await unitAddresses(post, isBulletin ? "notifyBulletins" : "notifyNewPosts", {}, [author]);
    if (isBulletin) await sendBulletinNotification(units, authorLabel(post), post.title, post.section.name, url);
    // A unit named on a post is told that it was: the post is not one the whole building reads.
    else await sendNewPostNotification(units, authorLabel(post), post.title, post.section.name, url, post.visibility === "units");
    // Not to an address that has just been told as a unit.
    const admins = await forwardAddresses(post, [author, ...units]);
    await sendPostForwardEmail(admins, post.title, post.section.name, url);
  } catch (err) {
    console.error("[notify] Failed to notify about a new post:", err);
  }
}

/** A comment was added. The unit that wrote the post is told, unless the comment is its own. */
export async function notifyNewComment(commentId: string): Promise<void> {
  try {
    const comment = await prisma.comment.findUnique({
      where: { id: commentId },
      select: {
        adminId: true,
        authorRole: true,
        authorSide: true,
        unit: { select: { label: true, email: true } },
        admin: { select: { email: true } },
        post: { select: { id: true, title: true, buildingId: true, unitId: true } },
      },
    });
    if (!comment?.post.unitId) return;

    const commenter = comment.unit?.email ?? comment.admin?.email;
    const [to] = await unitAddresses(comment.post, "notifyComments", { id: comment.post.unitId }, [commenter]);
    if (to) await sendCommentNotification(to, authorLabel(comment), comment.post.title, postUrl(comment.post.id));
  } catch (err) {
    console.error("[notify] Failed to notify about a comment:", err);
  }
}

/** An admin, whose address is `changedBy`, changed a post's status. The unit that wrote the post is told. */
export async function notifyStatusChange(
  postId: string,
  oldStatus: PostStatus | null,
  newStatus: PostStatus,
  changedBy: string,
): Promise<void> {
  try {
    const post = await prisma.post.findUnique({
      where: { id: postId },
      select: { id: true, title: true, buildingId: true, unitId: true },
    });
    if (!post?.unitId) return;

    const [to] = await unitAddresses(post, "notifyStatusChange", { id: post.unitId }, [changedBy]);
    if (to) await sendStatusChangeNotification(to, post.title, oldStatus, newStatus, postUrl(post.id));
  } catch (err) {
    console.error("[notify] Failed to notify about a status change:", err);
  }
}
