import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "./db";
import { can, onTenantSide, type AdminViewer } from "./permissions";

/**
 * Whoever is looking at posts. A session fits as it is; code that acts for someone without a
 * session (the weekly digest, auto-forwarded posts) builds one for each recipient.
 *
 * A unit says since when it has had its door code: `since` is units.qr_token_created_at,
 * the moment the account that is looking began. A unit is an apartment, and its account is
 * one household's: rotating the door code ends it, and what that account alone could read
 * is not the next household's. The type has no unit without `since`, so that nothing can
 * ask a rule about a unit and forget which of its accounts is asking.
 *
 * An admin says which building it is in, which side of that building its role is on and
 * what the role holds (AdminViewer in permissions.ts): for an admin who is not signed in,
 * viewerFor(role, buildingId) makes one. No rule here asks what a role is called.
 */
export type PostViewer = { type: "unit"; unitId: string; buildingId: string; since: Date } | AdminViewer;

/**
 * When a unit viewer's account began, or null for a viewer that does not say. A rule then
 * gives it nothing that is a unit's own. Prisma drops a filter whose value is undefined, so
 * a missing date must never reach a query: the query would return every account's rows.
 */
export function accountStart(viewer: { since: Date }): Date | null {
  const { since } = viewer;
  return since instanceof Date && !Number.isNaN(since.getTime()) ? since : null;
}

const NO_POSTS: Prisma.PostWhereInput = { id: { in: [] } };
const NO_SECTIONS: Prisma.SectionWhereInput = { id: { in: [] } };

// What the tenant side's admins are shown, with and without the permission to read what
// tenants write for the tenant rep only. A post to named units and a draft are for the
// units they name and for nobody else: no admin account opens either.
const FOR_THE_REPS: Prisma.PostWhereInput = { visibility: { in: ["building", "admin_only"] } };
const FOR_THE_BUILDING: Prisma.PostWhereInput = { visibility: "building" };

/**
 * THE rule for which posts a viewer may see. Every page, route, email and lookup that reads
 * posts, or anything that hangs off a post (comments, images, translations, counts), filters
 * through this one function, so a change to who sees what is made here and nowhere else.
 *
 * A post has one of four levels (posts.visibility), chosen by its author and fixed once the
 * post is posted:
 *
 *   building    every unit and every admin of its building
 *   admin_only  the unit that wrote it, the tenant rep and a system admin
 *   units       the unit that wrote it and the units it names (post_recipients)
 *   draft       the unit that wrote it, until that unit posts it
 *
 * - A unit sees its building's posts at the level "building", the posts that name it, and
 *   its own posts whatever their level. The last two are its account's, not the
 *   apartment's: it sees them from the moment its door code was issued (`since`). What the
 *   household before it wrote for the tenant rep, for chosen units or as a draft, and what
 *   other units shared with that household, is not shown to it. The readers those posts
 *   had besides that household keep them.
 * - An admin on the tenant side sees the "building" posts of its building, in every
 *   section, as any unit of the building does; and the "admin_only" posts with the
 *   permission "read_rep_posts", which the tenant rep's role holds.
 * - An admin on the management side is the party tenants organize against: "building" posts
 *   of its building only, and none of those in a tenant-only section
 *   (sectionVisibilityWhere, below). No permission widens that: the side is asked first.
 *   A viewer whose side is missing or unknown is given the same.
 * - A system admin sees what a tenant rep sees, in the building it has entered or, with
 *   none, in all ("manage_buildings").
 *
 * Combine it with other conditions through AND, never by spreading: both sides may use OR.
 *   where: { AND: [postVisibilityWhere(session), { sectionId }] }
 *   where: { AND: [{ id }, postVisibilityWhere(session)] }            // one post, or null
 *   where: { id, post: postVisibilityWhere(session) }                 // a comment
 */
export function postVisibilityWhere(viewer: PostViewer): Prisma.PostWhereInput {
  if (viewer.type === "unit") {
    const since = accountStart(viewer);
    if (!since) return { buildingId: viewer.buildingId, visibility: "building" };
    // Written, or shared with the unit, since this account began. A post is dated when it
    // is posted (a draft: when it is saved first), and a draft posted later is dated again.
    const ofThisAccount = { createdAt: { gte: since } };
    return {
      buildingId: viewer.buildingId,
      OR: [
        { visibility: "building" },
        { unitId: viewer.unitId, ...ofThisAccount },
        // The level is asked for as well: a unit named on a post of another level (a draft
        // that was addressed and saved again) is not one of its readers.
        { visibility: "units", recipients: { some: { unitId: viewer.unitId } }, ...ofThisAccount },
      ],
    };
  }
  // The side first: only the tenant side is ever asked what it holds.
  const levels = onTenantSide(viewer) && can(viewer, "read_rep_posts") ? FOR_THE_REPS : FOR_THE_BUILDING;
  // An admin never sees outside the building it is in. With none, only a system admin sees
  // anything: every building's posts. (getSession() gives any other admin no session
  // without a building, but a viewer can also be built by hand.)
  if (typeof viewer.buildingId !== "string" || !viewer.buildingId) return can(viewer, "manage_buildings") ? levels : NO_POSTS;
  if (onTenantSide(viewer)) return { buildingId: viewer.buildingId, ...levels };
  // The management side, and any viewer whose side is not known. A post is never shown to
  // someone its section is hidden from.
  return { buildingId: viewer.buildingId, visibility: "building", section: sectionVisibilityWhere(viewer) };
}

/**
 * THE rule for which sections a viewer is shown, and may be told exist. A section marked
 * tenant-only (sections.tenant_only) is for the tenant side of its building: its units, its
 * admins on the tenant side, and a system admin. An admin on the management side is given no
 * sign of it: not the section, not a post or a comment in it, not a count, not an email,
 * and no answer that differs from the answer for a section that is not there. The same
 * goes for a viewer whose side is missing or unknown. No permission opens such a section:
 * the side alone decides.
 *
 * Every list of sections and every lookup of one by id or slug goes through this, combined
 * with other conditions through AND:
 *   where: sectionVisibilityWhere(session)                                // the list
 *   where: { AND: [{ id: sectionId }, sectionVisibilityWhere(session)] }  // one, or null
 */
export function sectionVisibilityWhere(viewer: PostViewer): Prisma.SectionWhereInput {
  if (viewer.type === "unit") return { buildingId: viewer.buildingId };
  // With no building, only a system admin is shown any: those of every building.
  if (typeof viewer.buildingId !== "string" || !viewer.buildingId) return can(viewer, "manage_buildings") ? {} : NO_SECTIONS;
  if (onTenantSide(viewer)) return { buildingId: viewer.buildingId };
  return { buildingId: viewer.buildingId, tenantOnly: false };
}

/** Whether `viewer` may see one post: the rule above, asked of the database. */
export async function canViewPost(viewer: PostViewer, postId: string): Promise<boolean> {
  // Prisma drops an undefined filter, which would turn this into "is any post visible".
  if (typeof postId !== "string" || !postId) return false;
  const visible = await prisma.post.count({ where: { AND: [{ id: postId }, postVisibilityWhere(viewer)] } });
  return visible > 0;
}

/**
 * Posts are attributed to units, not people. Who lives where is told to an admin whose role
 * holds "tenant_names", which only a role on the tenant side can: tenant names, and which
 * units have registered, never reach the management side.
 */
export function canSeeTenantNames(viewer: PostViewer): boolean {
  return can(viewer, "tenant_names");
}
