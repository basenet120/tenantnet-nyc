import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { resolveRole, roleStamp } from "@/lib/permissions";
import { MEMBERSHIP_ROLE } from "@/lib/roles";

// Admin accounts as a test read their rows before phase B7, when an admin's row held its
// role, its one building and its email settings. Those are now on the role the account has
// in a building (admin_memberships). A test that checked them on the row checks the same
// values here, for an account with a role in one building, which is all there was.

const ORDER = ["system_admin", "tenant_rep", "mgmt_rep"];

/**
 * Every admin account that matches `where`, each with what its row used to hold: `role`,
 * `buildingId` and the three email settings. A system admin has the role "system_admin" and
 * no building. An account with no role anywhere has the role null. In the order the roles
 * were listed in: system admins, tenant reps, management reps, then by address.
 */
export async function adminsAsBefore(where: Prisma.AdminWhereInput = {}) {
  const admins = await prisma.admin.findMany({
    where,
    orderBy: { email: "asc" },
    include: { memberships: { orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: { ...MEMBERSHIP_ROLE, autoForwardPosts: true, autoForwardSections: true, notifyDigest: true } } },
  });
  const rows = admins.map(({ memberships, ...admin }) => {
    const [held] = memberships;
    return {
      ...admin,
      role: admin.isSystemAdmin ? "system_admin" : held ? roleStamp(resolveRole(held)) : null,
      buildingId: admin.isSystemAdmin ? null : (held?.buildingId ?? null),
      autoForwardPosts: held?.autoForwardPosts ?? false,
      autoForwardSections: held?.autoForwardSections ?? [],
      notifyDigest: held?.notifyDigest ?? false,
    };
  });
  const place = (role: string | null) => (role === null ? ORDER.length : ORDER.indexOf(role) + (ORDER.includes(role) ? 0 : ORDER.length + 1));
  return rows.sort((a, b) => place(a.role) - place(b.role));
}

/** One admin account, as above. */
export async function adminAsBefore(id: string) {
  const [admin] = await adminsAsBefore({ id });
  if (!admin) throw new Error(`No admin ${id}`);
  return admin;
}
