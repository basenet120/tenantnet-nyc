import type { AdminRole, Prisma } from "@/generated/prisma/client";
import { prisma } from "./db";

/**
 * Whoever is looking at posts. A session fits as it is; code that acts for someone without a
 * session (the weekly digest, auto-forwarded posts) builds one for each recipient.
 */
export type PostViewer =
  | { type: "unit"; unitId: string; buildingId: string }
  | { type: "admin"; role: AdminRole; buildingId: string | null };

const NO_POSTS: Prisma.PostWhereInput = { id: { in: [] } };
const NO_SECTIONS: Prisma.SectionWhereInput = { id: { in: [] } };

// What the tenant side's admins are shown. A post to named units and a draft are for the
// units they name and for nobody else: no admin account opens either.
const FOR_TENANT_SIDE_ADMINS: Prisma.PostWhereInput = { visibility: { in: ["building", "admin_only"] } };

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
 *   its own posts whatever their level.
 * - A tenant rep sees the "building" and "admin_only" posts of its building.
 * - A management rep is the party tenants organize against: "building" posts of its building
 *   only, and none of those in a tenant-only section (sectionVisibilityWhere, below).
 * - A system admin sees what a tenant rep sees, in the building it has entered or, with
 *   none, in all.
 *
 * Combine it with other conditions through AND, never by spreading: both sides may use OR.
 *   where: { AND: [postVisibilityWhere(session), { sectionId }] }
 *   where: { AND: [{ id }, postVisibilityWhere(session)] }            // one post, or null
 *   where: { id, post: postVisibilityWhere(session) }                 // a comment
 */
export function postVisibilityWhere(viewer: PostViewer): Prisma.PostWhereInput {
  if (viewer.type === "unit") {
    return {
      buildingId: viewer.buildingId,
      OR: [
        { visibility: "building" },
        { unitId: viewer.unitId },
        // The level is asked for as well: a unit named on a post of another level (a draft
        // that was addressed and saved again) is not one of its readers.
        { visibility: "units", recipients: { some: { unitId: viewer.unitId } } },
      ],
    };
  }
  if (viewer.role === "system_admin") {
    return viewer.buildingId ? { buildingId: viewer.buildingId, ...FOR_TENANT_SIDE_ADMINS } : FOR_TENANT_SIDE_ADMINS;
  }
  // Building admins never see outside their building. Without one (getSession() gives such
  // an admin no session, but a viewer can also be built by hand) they see nothing.
  if (!viewer.buildingId) return NO_POSTS;
  if (viewer.role === "tenant_rep") return { buildingId: viewer.buildingId, ...FOR_TENANT_SIDE_ADMINS };
  // mgmt_rep, and any role added later until it is given a rule of its own. A post is
  // never shown to someone its section is hidden from.
  return { buildingId: viewer.buildingId, visibility: "building", section: sectionVisibilityWhere(viewer) };
}

/**
 * THE rule for which sections a viewer is shown, and may be told exist. A section marked
 * tenant-only (sections.tenant_only) is for the tenant side of its building: its units, its
 * tenant rep, and a system admin. A management rep is given no sign of it: not the section,
 * not a post or a comment in it, not a count, not an email, and no answer that differs from
 * the answer for a section that is not there. The same goes for a role added later, until
 * it is given a rule of its own.
 *
 * Every list of sections and every lookup of one by id or slug goes through this, combined
 * with other conditions through AND:
 *   where: sectionVisibilityWhere(session)                                // the list
 *   where: { AND: [{ id: sectionId }, sectionVisibilityWhere(session)] }  // one, or null
 */
export function sectionVisibilityWhere(viewer: PostViewer): Prisma.SectionWhereInput {
  if (viewer.type === "unit") return { buildingId: viewer.buildingId };
  if (viewer.role === "system_admin") return viewer.buildingId ? { buildingId: viewer.buildingId } : {};
  if (!viewer.buildingId) return NO_SECTIONS;
  if (viewer.role === "tenant_rep") return { buildingId: viewer.buildingId };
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
 * Posts are attributed to units, not people. Only the tenant side of a building is told who
 * lives where: tenant names, and which units have registered, never reach a management rep.
 */
export function canSeeTenantNames(viewer: PostViewer): boolean {
  return viewer.type === "admin" && (viewer.role === "tenant_rep" || viewer.role === "system_admin");
}
