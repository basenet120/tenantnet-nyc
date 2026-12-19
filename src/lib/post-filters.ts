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

/**
 * THE rule for which posts a viewer may see. Every page, route, email and lookup that reads
 * posts, or anything that hangs off a post (comments, images, translations, counts), filters
 * through this one function, so a change to who sees what is made here and nowhere else.
 *
 * - A unit sees its building's public posts, and its own posts whatever their visibility.
 * - A tenant rep sees every post in its building.
 * - A management rep is the party tenants organize against: public posts of its building only.
 * - A system admin sees every post, in the building it has entered or, with none, in all.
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
      OR: [{ visibility: "public" }, { unitId: viewer.unitId }],
    };
  }
  if (viewer.role === "system_admin") {
    return viewer.buildingId ? { buildingId: viewer.buildingId } : {};
  }
  // Building admins never see outside their building. admins.building_id becomes null if the
  // building is deleted: such an admin sees nothing, rather than every building.
  if (!viewer.buildingId) return NO_POSTS;
  if (viewer.role === "tenant_rep") return { buildingId: viewer.buildingId };
  // mgmt_rep, and any role added later until it is given a rule of its own.
  return { buildingId: viewer.buildingId, visibility: "public" };
}

/** Whether `viewer` may see one post: the rule above, asked of the database. */
export async function canViewPost(viewer: PostViewer, postId: string): Promise<boolean> {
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
