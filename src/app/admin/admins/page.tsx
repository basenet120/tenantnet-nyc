import { notFound, redirect } from "next/navigation";
import AdminNav from "@/components/admin-nav";
import { MembersManager } from "@/components/members-manager";
import { getSession, sessionBuildingId } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { getAdminStrings } from "@/lib/get-admin-strings";
import { accessOf, can } from "@/lib/permissions";
import { membersAndRoles } from "@/lib/role-assignment";
import { adminTitled } from "@/lib/page-title";

export const generateMetadata = adminTitled("admins_title", (session) => can(session, "assign_roles"));

/**
 * Who has which role in the building, for whoever gives roles there: the tenant rep, a
 * system admin who has entered the building, and any role that holds "assign_roles". Anyone
 * else is not told the page exists. What is shown and what may be done is decided in
 * src/lib/role-assignment.ts; this page lists it.
 */
export default async function BuildingAdminsPage() {
  const session = await getSession();
  if (!session || session.type !== "admin") {
    redirect("/admin/login");
  }
  if (!can(session, "assign_roles")) notFound();

  // A system admin gives roles in a building after entering it.
  const buildingId = sessionBuildingId(session);
  if (!buildingId) redirect("/admin/system");

  const [building, { members, roles }, { t }] = await Promise.all([
    prisma.building.findUnique({ where: { id: buildingId }, select: { name: true } }),
    membersAndRoles(session, buildingId),
    getAdminStrings(),
  ]);

  return (
    <div className="container-wide py-8">
      <div className="mb-6">
        <p className="section-label border-b-0 mb-1">{t("building_title")}</p>
        <h1 className="text-3xl tracking-tight">{t("admins_title")}</h1>
      </div>

      <AdminNav current="/admin/admins" access={accessOf(session)} buildingName={can(session, "manage_buildings") ? building?.name ?? undefined : undefined} />

      <MembersManager members={members} roles={roles} />
    </div>
  );
}
