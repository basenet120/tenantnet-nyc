"use client";

import Link from "next/link";
import { MESSAGES_PATH } from "@/lib/message-limits";
import { can, onTenantSide, type Access } from "@/lib/permissions";
import { useAdminContext } from "@/lib/use-admin-context";
import { BuildingSwitcher } from "./building-switcher";
import { ExitBuildingButton } from "./exit-building-button";
import { useAdminI18n } from "./admin-i18n-provider";

const isAdmin = (access: Access) => access?.type === "admin";

// `shows`: who can use the page. The page and the routes behind it refuse anyone else.
const allNavItems = [
  { key: "building_dashboard" as const, href: "/admin", shows: isAdmin },
  { key: "building_units" as const, href: "/admin/units", shows: (access: Access) => can(access, "door_codes") },
  { key: "building_moderation" as const, href: "/admin/moderation", shows: (access: Access) => can(access, "moderate") },
  // An admin's own email settings in this building. A system admin belongs to no building and is sent nothing.
  { key: "building_notifications" as const, href: "/admin/notifications", shows: (access: Access) => isAdmin(access) && !can(access, "manage_buildings") },
  // The audit log is a tenant page: the same one the building's tenants read.
  { key: "building_log" as const, href: "/audit-log", shows: onTenantSide },
  // The building's inbox of sent reports is a tenant-side page, like the log. A management rep has none.
  { key: "building_reports" as const, href: "/reports", shows: (access: Access) => can(access, "reports") },
  // Private messages with tenants. A management rep takes no part, and is not told that there are any.
  { key: "building_messages" as const, href: MESSAGES_PATH, shows: (access: Access) => can(access, "messages") },
  // One page for every role: a management rep reads there the documents shared with it.
  { key: "building_vault" as const, href: "/vault", shows: isAdmin },
  // Who has which role in the building: for whoever gives roles there.
  { key: "building_roles" as const, href: "/admin/admins", shows: (access: Access) => can(access, "assign_roles") },
  // What anyone on the internet may read about the building, and whether they may.
  { key: "building_public_page" as const, href: "/admin/public-page", shows: (access: Access) => can(access, "public_page") },
];

/** The links of a building's admin pages that an admin with this access can use. */
export function adminNavItems(access: Access) {
  return allNavItems.filter((item) => item.shows(access));
}

export default function AdminNav({
  current,
  access,
  buildingName,
}: {
  current: string;
  access: Access;
  buildingName?: string;
}) {
  const { t } = useAdminI18n();
  const navItems = adminNavItems(access);
  const isSystemAdmin = can(access, "manage_buildings");
  const isSystemAdminInBuilding = isSystemAdmin && buildingName;
  // An account with a role in several buildings goes from one to another here. Known once
  // the page is in the browser: the server draws the row without it.
  const { buildings } = useAdminContext();
  const hasOtherBuildings = !isSystemAdmin && buildings > 1;

  return (
    <div>
      {isSystemAdminInBuilding && (
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-2 bg-[var(--color-terracotta)]/10 border-2 border-[var(--color-terracotta)]/30 mb-3">
          <p className="text-xs text-[var(--color-terracotta-light)]">
            <span className="font-display uppercase tracking-wider">{t("role_system_admin")}</span>
            {" "}{t("system_viewing")}{" "}
            <strong className="text-offwhite"><bdi>{buildingName}</bdi></strong>
          </p>
          <ExitBuildingButton />
        </div>
      )}
      {/* Above the row, not in it: the row scrolls, and would cut the list of buildings off. */}
      {hasOtherBuildings && (
        <div className="flex justify-end mb-3">
          <BuildingSwitcher own />
        </div>
      )}
      {/* Where the links do not fit in one row, on a phone, the row scrolls sideways. Left to
          overflow, it made every admin page as wide as the row. The line under the row is
          the wrapper's, so that the row can scroll and the current link still sits on it. */}
      <div className="border-b-2 border-border">
        <nav aria-label={t("a11y_nav_admin")} className="flex gap-0 overflow-x-auto -mb-[2px]">
          {navItems.map((item) => {
            // The messages page has a policy of its own, which a browser takes with a whole page.
            const Anchor = item.href === MESSAGES_PATH ? "a" : Link;
            return (
              <Anchor
                key={item.href}
                href={item.href}
                aria-current={current === item.href ? "page" : undefined}
                className={`shrink-0 whitespace-nowrap px-5 py-3 font-display text-[0.8125rem] tracking-[0.08em] uppercase no-underline transition-colors duration-150 border-b-[3px] ${
                  current === item.href
                    ? "text-terracotta border-b-terracotta"
                    : "text-offwhite-dim hover:text-offwhite border-b-transparent"
                }`}
              >
                {t(item.key)}
              </Anchor>
            );
          })}
          {isSystemAdmin && !isSystemAdminInBuilding && (
            <Link
              href="/admin/system"
              className="ms-auto shrink-0 whitespace-nowrap px-5 py-3 font-display text-[0.8125rem] tracking-[0.08em] uppercase no-underline transition-colors duration-150 text-offwhite-dim hover:text-offwhite border-b-[3px] border-b-transparent"
            >
              {t("nav_system")}
            </Link>
          )}
        </nav>
      </div>
    </div>
  );
}
