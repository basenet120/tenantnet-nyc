import { redirect } from "next/navigation";
import AdminNav from "@/components/admin-nav";
import { AdminNotificationSettings } from "@/components/admin-notification-settings";
import { getSession, sessionBuildingId } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { getAdminStrings } from "@/lib/get-admin-strings";
import { accessOf, can } from "@/lib/permissions";
import { sectionVisibilityWhere } from "@/lib/post-filters";
import { ownMembership } from "@/lib/roles";
import { adminTitled } from "@/lib/page-title";

export const generateMetadata = adminTitled("building_notifications");

export default async function AdminNotificationsPage() {
  const session = await getSession();
  if (!session || session.type !== "admin") {
    redirect("/admin/login");
  }

  // The settings are the signed-in admin's own, in the building it is in: they are kept
  // with its role there. A system admin has a role in no building, whichever it has entered.
  const admin = await ownMembership(session);
  // Through the rule for sections: a management rep is not offered a tenant-only section,
  // or told by this list that one exists.
  const sections = admin?.buildingId
    ? await prisma.section.findMany({
        where: sectionVisibilityWhere(session),
        orderBy: { sortOrder: "asc" },
        select: { id: true, name: true },
      })
    : [];
  const chosen = Array.isArray(admin?.autoForwardSections) ? admin.autoForwardSections : [];

  // A system admin sees the name of the building it has entered, as on the other admin pages.
  const viewingId = can(session, "manage_buildings") ? sessionBuildingId(session) : null;
  const viewing = viewingId ? await prisma.building.findUnique({ where: { id: viewingId }, select: { name: true } }) : null;

  const { t } = await getAdminStrings();

  return (
    <div className="container-wide py-8">
      <div className="mb-6">
        <p className="section-label border-b-0 mb-1">{t("building_title")}</p>
        <h1 className="text-3xl tracking-tight">{t("notif_title")}</h1>
      </div>

      <AdminNav current="/admin/notifications" access={accessOf(session)} buildingName={viewing?.name} />

      <div className="mt-8 max-w-2xl">
        {admin?.buildingId ? (
          <AdminNotificationSettings
            initial={{
              autoForwardPosts: admin.autoForwardPosts,
              autoForwardSections: sections.filter((section) => chosen.includes(section.id)).map((section) => section.id),
              notifyDigest: admin.notifyDigest,
            }}
            sections={sections}
          />
        ) : (
          <p className="text-sm text-[var(--color-text-secondary)]">{t("notif_no_building")}</p>
        )}
      </div>
    </div>
  );
}
