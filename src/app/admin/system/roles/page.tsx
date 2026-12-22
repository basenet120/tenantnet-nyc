import { redirect } from "next/navigation";
import { RolesManager } from "@/components/roles-manager";
import SystemAdminNav from "@/components/system-admin-nav";
import { getSession } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { getAdminStrings } from "@/lib/get-admin-strings";
import { accessOf, can } from "@/lib/permissions";
import { listRoles } from "@/lib/role-definitions";
import { adminTitled } from "@/lib/page-title";

export const generateMetadata = adminTitled("roles_title");

/**
 * Where a system admin defines roles: the three that are built in, which cannot be changed,
 * and the ones it defined. What a role may hold on each side is decided in
 * src/lib/permissions.ts and refused again in src/lib/role-definitions.ts; this page offers
 * what is allowed.
 */
export default async function RolesPage() {
  const session = await getSession();
  if (!session || session.type !== "admin" || !can(session, "define_roles")) {
    redirect("/admin/login");
  }

  const [roles, pendingSignups, { t }] = await Promise.all([
    listRoles(),
    prisma.buildingSignup.count({ where: { status: "pending" } }),
    getAdminStrings(),
  ]);

  return (
    <div className="container-wide py-8">
      <div className="mb-6">
        <p className="section-label border-b-0 mb-1">{t("system_title")}</p>
        <h1 className="text-3xl tracking-tight">{t("roles_title")}</h1>
      </div>

      <SystemAdminNav current="/admin/system/roles" pendingSignups={pendingSignups} access={accessOf(session)} />

      <RolesManager builtIn={roles.builtIn} roles={roles.roles} mayHold={roles.mayHold} />
    </div>
  );
}
