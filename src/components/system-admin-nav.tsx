"use client";

import Link from "next/link";
import { can, type Access } from "@/lib/permissions";
import { useAdminContext } from "@/lib/use-admin-context";
import { useAdminI18n } from "./admin-i18n-provider";
import { BuildingSwitcher } from "./building-switcher";

const allNavItems = [
  { key: "system_dashboard" as const, href: "/admin/system" },
  { key: "system_buildings" as const, href: "/admin/system/buildings" },
  { key: "system_signups" as const, href: "/admin/system/signups" },
  // Where roles are defined: for a reader known to define them. One of these pages is drawn
  // in the browser, and the server sends its frame to whoever asks for the address.
  { key: "system_roles" as const, href: "/admin/system/roles", shows: (access: Access) => can(access, "define_roles") },
  { key: "system_log" as const, href: "/audit-log" },
];

/** The links of the system pages for a reader with this access. */
export function systemNavItems(access: Access) {
  return allNavItems.filter((item) => !item.shows || item.shows(access));
}

export default function SystemAdminNav({
  current,
  pendingSignups = 0,
  access,
}: {
  current: string;
  pendingSignups?: number;
  /** Who is looking, from a page the server draws. A page drawn in the browser leaves it out and reads it there. */
  access?: Access;
}) {
  const { t } = useAdminI18n();
  const read = useAdminContext();
  const navItems = systemNavItems(access === undefined ? read.access : access);
  return (
    <nav aria-label={t("a11y_nav_system")} className="flex flex-wrap items-center gap-0 border-b-2 border-border">
      {navItems.map((item) => (
        <Link
          key={item.href}
          href={item.href}
          aria-current={current === item.href ? "page" : undefined}
          className={`relative px-5 py-3 font-display text-[0.8125rem] tracking-[0.08em] uppercase no-underline transition-colors duration-150 ${
            current === item.href
              ? "text-terracotta border-b-[3px] border-b-terracotta -mb-[2px]"
              : "text-offwhite-dim hover:text-offwhite -mb-[2px] border-b-[3px] border-b-transparent"
          }`}
        >
          {t(item.key)}
          {item.key === "system_signups" && pendingSignups > 0 && (
            <span className="ms-2 inline-flex items-center justify-center min-w-[1.25rem] h-5 px-1.5 text-[0.625rem] font-bold bg-[var(--color-danger)] text-offwhite rounded-full">
              {t("system_pending_label").replace("{count}", String(pendingSignups))}
            </span>
          )}
        </Link>
      ))}
      <div className="ms-auto flex flex-wrap items-center gap-2 py-1.5 pe-2">
        <BuildingSwitcher />
        <Link
          href="/admin/onboard"
          className="px-4 py-2 font-display text-[0.8125rem] tracking-[0.08em] uppercase no-underline transition-colors duration-150 text-terracotta hover:text-terracotta-light border-2 border-terracotta hover:border-terracotta-light"
        >
          {t("system_onboard")}
        </Link>
      </div>
    </nav>
  );
}
