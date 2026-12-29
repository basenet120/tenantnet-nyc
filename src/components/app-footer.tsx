"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { can, onTenantSide, type Access } from "@/lib/permissions";
import { useI18n } from "./i18n-provider";

/** `access` is the visitor's, read from their session by the layout; null with no session. */
export function AppFooter({ access }: { access: Access }) {
  const { t } = useI18n();
  const pathname = usePathname();

  // Don't show on landing, login, register, admin login, or auth pages
  if (
    pathname === "/" ||
    pathname === "/login" ||
    pathname === "/register" ||
    pathname === "/admin/login" ||
    pathname.startsWith("/auth/")
  ) {
    return null;
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const tt = t as (key: any) => string;
  const navItems = footerLinks(pathname, access, tt);
  if (navItems.length === 0) return null;

  return (
    <nav
      aria-label={t("a11y_nav_footer")}
      className="fixed bottom-0 inset-x-0 z-40 border-t border-[var(--color-border)] backdrop-blur-md"
      style={{
        background: "linear-gradient(180deg, rgba(26,26,26,0.85) 0%, rgba(26,26,26,0.95) 100%)",
        boxShadow: "0 -2px 12px rgba(0,0,0,0.4), inset 0 1px 0 rgba(255,255,255,0.04)",
      }}
    >
      <div className="flex items-center justify-around max-w-lg mx-auto">
        {navItems.map((item) => {
          const isActive = pathname === item.href;
          return (
            <Link
              key={item.href}
              href={item.href}
              aria-current={isActive ? "page" : undefined}
              className={`relative flex min-w-0 flex-col items-center gap-0.5 py-2.5 px-2 sm:px-4 text-center no-underline transition-all ${
                isActive
                  ? "text-terracotta"
                  : "text-[var(--color-text-secondary)] hover:text-offwhite"
              }`}
            >
              {isActive && (
                <span
                  className="absolute top-0 inset-x-4 h-[2px] bg-terracotta rounded-full"
                  aria-hidden="true"
                />
              )}
              <span aria-hidden="true">{item.icon}</span>
              <span className="max-w-full text-[0.5625rem] font-display uppercase tracking-wider wrap-anywhere">
                {item.label}
              </span>
            </Link>
          );
        })}
      </div>
    </nav>
  );
}

// `shows`: who can use the page. The APIs behind it refuse what anyone else asks it to do.
type Shows = (access: Access) => boolean;
type NavItem = { href: string; label: string; icon: React.ReactNode; shows: Shows };

const EVERYONE: Shows = (access) => access !== null;
const ADMINS: Shows = (access) => access?.type === "admin";
// A unit posts, and an admin whose role holds "post". A management rep reads public posts
// and comments on them: it does not post, moderate or handle door codes.
const WHO_POSTS: Shows = (access) => access?.type === "unit" || can(access, "post");
// The admin log is for the tenant side: a building's units, and its admins on that side.
const TENANT_SIDE: Shows = (access) => access?.type === "unit" || onTenantSide(access);
const SYSTEM_ADMINS: Shows = (access) => can(access, "manage_buildings");

/** The links the footer shows on `pathname` to a visitor with this access: the ones they can use. */
export function footerLinks(pathname: string, access: Access, t: (key: string) => string): NavItem[] {
  const isAdmin = pathname.startsWith("/admin");
  const isSystem = pathname.startsWith("/admin/system");
  const navItems = isAdmin ? getAdminNav(isSystem, t) : getTenantNav(t);
  return navItems.filter((item) => item.shows(access));
}

function getTenantNav(t: (key: string) => string): NavItem[] {
  return [
    {
      href: "/dashboard",
      label: t("nav_dashboard"),
      icon: <HomeIcon />,
      shows: EVERYONE,
    },
    {
      href: "/new-post",
      label: t("footer_new_post"),
      icon: <PlusIcon />,
      shows: WHO_POSTS,
    },
    // What the building's admins did. A management rep is shown none of it.
    {
      href: "/audit-log",
      label: t("footer_log"),
      icon: <LogIcon />,
      shows: TENANT_SIDE,
    },
    {
      href: "/settings",
      label: t("footer_settings"),
      icon: <SettingsIcon />,
      shows: EVERYONE,
    },
  ];
}

function getAdminNav(isSystem: boolean, t: (key: string) => string): NavItem[] {
  if (isSystem) {
    return [
      { href: "/admin/system", label: t("nav_dashboard"), icon: <HomeIcon />, shows: SYSTEM_ADMINS },
      { href: "/admin/system/buildings", label: t("breadcrumb_buildings"), icon: <BuildingIcon />, shows: SYSTEM_ADMINS },
      { href: "/admin/system/signups", label: t("breadcrumb_signups"), icon: <InboxIcon />, shows: SYSTEM_ADMINS },
      { href: "/settings", label: t("footer_settings"), icon: <SettingsIcon />, shows: EVERYONE },
    ];
  }
  return [
    { href: "/admin", label: t("nav_dashboard"), icon: <HomeIcon />, shows: ADMINS },
    { href: "/admin/moderation", label: t("breadcrumb_moderation"), icon: <ShieldIcon />, shows: (access) => can(access, "moderate") },
    { href: "/admin/units", label: t("breadcrumb_units"), icon: <GridIcon />, shows: (access) => can(access, "door_codes") },
    { href: "/settings", label: t("footer_settings"), icon: <SettingsIcon />, shows: EVERYONE },
  ];
}

function HomeIcon() {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5" viewBox="0 0 20 20" fill="currentColor">
      <path d="M10.707 2.293a1 1 0 00-1.414 0l-7 7a1 1 0 001.414 1.414L4 10.414V17a1 1 0 001 1h2a1 1 0 001-1v-2a1 1 0 011-1h2a1 1 0 011 1v2a1 1 0 001 1h2a1 1 0 001-1v-6.586l.293.293a1 1 0 001.414-1.414l-7-7z" />
    </svg>
  );
}

function PlusIcon() {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5" viewBox="0 0 20 20" fill="currentColor">
      <path fillRule="evenodd" d="M10 3a1 1 0 011 1v5h5a1 1 0 110 2h-5v5a1 1 0 11-2 0v-5H4a1 1 0 110-2h5V4a1 1 0 011-1z" clipRule="evenodd" />
    </svg>
  );
}

function LogIcon() {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5" viewBox="0 0 20 20" fill="currentColor">
      <path fillRule="evenodd" d="M4 4a2 2 0 012-2h4.586A2 2 0 0112 2.586L15.414 6A2 2 0 0116 7.414V16a2 2 0 01-2 2H6a2 2 0 01-2-2V4zm2 6a1 1 0 011-1h6a1 1 0 110 2H7a1 1 0 01-1-1zm1 3a1 1 0 100 2h6a1 1 0 100-2H7z" clipRule="evenodd" />
    </svg>
  );
}

function SettingsIcon() {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5" viewBox="0 0 20 20" fill="currentColor">
      <path fillRule="evenodd" d="M11.49 3.17c-.38-1.56-2.6-1.56-2.98 0a1.532 1.532 0 01-2.286.948c-1.372-.836-2.942.734-2.106 2.106.54.886.061 2.042-.947 2.287-1.561.379-1.561 2.6 0 2.978a1.532 1.532 0 01.947 2.287c-.836 1.372.734 2.942 2.106 2.106a1.532 1.532 0 012.287.947c.379 1.561 2.6 1.561 2.978 0a1.533 1.533 0 012.287-.947c1.372.836 2.942-.734 2.106-2.106a1.533 1.533 0 01.947-2.287c1.561-.379 1.561-2.6 0-2.978a1.532 1.532 0 01-.947-2.287c.836-1.372-.734-2.942-2.106-2.106a1.532 1.532 0 01-2.287-.947zM10 13a3 3 0 100-6 3 3 0 000 6z" clipRule="evenodd" />
    </svg>
  );
}

function BuildingIcon() {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5" viewBox="0 0 20 20" fill="currentColor">
      <path fillRule="evenodd" d="M4 4a2 2 0 012-2h8a2 2 0 012 2v12a1 1 0 110 2H4a1 1 0 110-2V4zm3 1h2v2H7V5zm2 4H7v2h2V9zm2-4h2v2h-2V5zm2 4h-2v2h2V9z" clipRule="evenodd" />
    </svg>
  );
}

function InboxIcon() {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5" viewBox="0 0 20 20" fill="currentColor">
      <path fillRule="evenodd" d="M5 3a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2V5a2 2 0 00-2-2H5zm0 2h10v7h-2l-1 2H8l-1-2H5V5z" clipRule="evenodd" />
    </svg>
  );
}

function ShieldIcon() {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5" viewBox="0 0 20 20" fill="currentColor">
      <path fillRule="evenodd" d="M2.166 4.999A11.954 11.954 0 0010 1.944 11.954 11.954 0 0017.834 5c.11.65.166 1.32.166 2.001 0 5.225-3.34 9.67-8 11.317C5.34 16.67 2 12.225 2 7c0-.682.057-1.35.166-2.001zm11.541 3.708a1 1 0 00-1.414-1.414L9 10.586 7.707 9.293a1 1 0 00-1.414 1.414l2 2a1 1 0 001.414 0l4-4z" clipRule="evenodd" />
    </svg>
  );
}

function GridIcon() {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5" viewBox="0 0 20 20" fill="currentColor">
      <path d="M5 3a2 2 0 00-2 2v2a2 2 0 002 2h2a2 2 0 002-2V5a2 2 0 00-2-2H5zM5 11a2 2 0 00-2 2v2a2 2 0 002 2h2a2 2 0 002-2v-2a2 2 0 00-2-2H5zM11 5a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2h-2a2 2 0 01-2-2V5zM11 13a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2h-2a2 2 0 01-2-2v-2z" />
    </svg>
  );
}
