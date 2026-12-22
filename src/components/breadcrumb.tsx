"use client";

import Link from "next/link";
import { usePathname, useSelectedLayoutSegment } from "next/navigation";
import { createContext, useContext, useLayoutEffect, useState, type ReactNode } from "react";
import { MESSAGES_PATH } from "@/lib/message-limits";
import { can, type Access } from "@/lib/permissions";
import { useI18n } from "./i18n-provider";
import { LanguagePicker } from "./language-picker";

/** Whether the page under the trail was not found, and how the page in its place says so. */
const Nowhere = createContext<[nowhere: boolean, say: (nowhere: boolean) => void]>([false, () => {}]);

/** Around the trail and the page, in the root layout: what lets the page tell the trail. */
export function BreadcrumbProvider({ children }: { children: ReactNode }) {
  return <Nowhere value={useState(false)}>{children}</Nowhere>;
}

/**
 * For src/app/not-found.tsx, which stands in for every page that refuses: tells the trail not
 * to name that page. Whether somebody may open a page is decided on the server, by the page,
 * and the 404 is all the browser hears of it. It draws the trail and the 404 at the same time,
 * and this runs before either is painted.
 */
export function LeadsNowhere() {
  const [, say] = useContext(Nowhere);
  useLayoutEffect(() => {
    say(true);
    return () => say(false);
  }, [say]);
  return null;
}

/** What Next.js calls the page of an address that has none. It draws that one on the server, where no effect runs. */
const NO_PAGE = "/_not-found";

/** `access` is the visitor's, read from their session by the layout; null with no session. */
export function Breadcrumb({ access }: { access: Access }) {
  const { t } = useI18n();
  const pathname = usePathname();
  const noPage = useSelectedLayoutSegment() === NO_PAGE;
  const [notFound] = useContext(Nowhere);

  // Don't show on landing, login, register, admin login, or auth pages
  if (
    pathname === "/" ||
    pathname === "/login" ||
    pathname === "/register" ||
    pathname === "/admin/login" ||
    pathname.startsWith("/auth")
  ) {
    return null;
  }

  const segments = buildBreadcrumb(pathname, t, access, noPage || notFound);

  return (
    <nav
      aria-label={t("a11y_nav_breadcrumb")}
      className="relative border-b border-[var(--color-border)]"
      style={{
        zIndex: 50,
        background: "linear-gradient(180deg, var(--color-charcoal-light) 0%, var(--color-charcoal) 100%)",
        boxShadow: "0 1px 0 rgba(255,255,255,0.03), 0 2px 8px rgba(0,0,0,0.25)",
      }}
    >
      <div className="max-w-5xl mx-auto px-5 sm:px-6 py-1.5 flex items-center justify-between gap-3">
        <ol className="flex min-w-0 flex-wrap items-center gap-1.5 text-[0.6875rem] font-display uppercase tracking-wider">
          {segments.map((seg, i) => (
            <li key={i} className="flex min-w-0 items-center gap-1.5">
              {i > 0 && (
                <span className="text-[var(--color-border-light)]" aria-hidden="true">/</span>
              )}
              {i < segments.length - 1 ? (
                <Link
                  href={seg.href}
                  className="py-1 text-[var(--color-text-secondary)] hover:text-offwhite transition-colors no-underline"
                >
                  {seg.label}
                </Link>
              ) : (
                <span aria-current="page" className="min-w-0 text-terracotta wrap-anywhere">{seg.label}</span>
              )}
            </li>
          ))}
        </ol>
        <LanguagePicker />
      </div>
    </nav>
  );
}

type Segment = { href: string; label: string };

/**
 * The trail shown on `pathname`: the last segment is the page itself, the ones before it are links.
 * Where nothing was found (`nowhere`) it has its first segment only, whatever the address: a
 * name would tell whoever was refused that there is such a page. The messages page is named
 * only to whoever has `access` to it, found or not.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function buildBreadcrumb(pathname: string, t: (key: any) => string, access: Access = null, nowhere = false): Segment[] {
  const trail = trailTo(pathname, t, access);
  return nowhere ? trail.slice(0, 1) : trail;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function trailTo(pathname: string, t: (key: any) => string, access: Access): Segment[] {
  // Admin routes
  if (pathname.startsWith("/admin")) {
    return buildAdminBreadcrumb(pathname, t);
  }

  // A building's public page: most of its visitors have no account, and no dashboard.
  if (pathname.startsWith("/building/")) {
    return [
      { href: "/", label: "TENANTNET.NYC" },
      { href: pathname, label: t("breadcrumb_public_page") },
    ];
  }

  // Tenant routes
  const crumbs: Segment[] = [
    { href: "/dashboard", label: t("nav_dashboard") },
  ];

  if (pathname === "/dashboard") return crumbs;

  if (pathname.startsWith("/section/")) {
    const slug = pathname.split("/")[2];
    crumbs.push({ href: pathname, label: slug?.replace(/-/g, " ") ?? t("breadcrumb_section") });
    return crumbs;
  }

  if (pathname.startsWith("/post/")) {
    crumbs.push({ href: pathname, label: t("breadcrumb_post") });
    return crumbs;
  }

  // One sent report, under the list it is on.
  if (pathname.startsWith("/reports/")) {
    crumbs.push({ href: "/reports", label: t("reports_title") });
    crumbs.push({ href: pathname, label: t("breadcrumb_report") });
    return crumbs;
  }

  // A meeting, a motion and the other pages of an association or a board, under its page.
  // Short names: three of them and the language picker have to fit a phone.
  if (pathname.startsWith("/governance/")) {
    const pages: Record<string, string> = {
      meetings: t("gov_crumb_meeting"),
      motions: t("gov_crumb_motion"),
      offices: t("gov_crumb_offices"),
      finances: t("gov_finances_title"),
      weights: t("gov_weights_title"),
    };
    crumbs.push({ href: "/governance", label: t("gov_crumb") });
    const label = pages[pathname.split("/")[2]];
    if (label) crumbs.push({ href: pathname, label });
    return crumbs;
  }

  const TENANT_ROUTES: Record<string, string> = {
    "/settings": t("settings_title"),
    "/new-post": t("new_post_title"),
    "/send-report": t("report_title"),
    "/reports": t("reports_title"),
    "/vault": t("vault_title"),
    "/audit-log": t("audit_title"),
    "/governance": t("gov_crumb"),
    "/mutual-aid/skills": t("skills_title"),
    "/mutual-aid/resources": t("resources_title"),
    ...((access?.type === "unit" || can(access, "messages")) && { [MESSAGES_PATH]: t("messages_title") }),
  };
  if (TENANT_ROUTES[pathname]) {
    crumbs.push({ href: pathname, label: TENANT_ROUTES[pathname] });
  }

  return crumbs;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function buildAdminBreadcrumb(pathname: string, t: (key: any) => string): Segment[] {
  // System admin routes
  if (pathname.startsWith("/admin/system")) {
    const crumbs: Segment[] = [
      { href: "/admin/system", label: t("breadcrumb_system") },
    ];

    if (pathname === "/admin/system") return crumbs;

    if (pathname === "/admin/system/buildings") {
      crumbs.push({ href: pathname, label: t("breadcrumb_buildings") });
      return crumbs;
    }

    if (pathname.startsWith("/admin/system/buildings/")) {
      crumbs.push({ href: "/admin/system/buildings", label: t("breadcrumb_buildings") });
      crumbs.push({ href: pathname, label: t("breadcrumb_building") });
      return crumbs;
    }

    if (pathname === "/admin/system/signups") {
      crumbs.push({ href: pathname, label: t("breadcrumb_signups") });
      return crumbs;
    }

    if (pathname === "/admin/system/roles") {
      crumbs.push({ href: pathname, label: t("breadcrumb_roles") });
      return crumbs;
    }

    return crumbs;
  }

  // Building admin routes
  const crumbs: Segment[] = [
    { href: "/admin", label: t("breadcrumb_admin") },
  ];

  if (pathname === "/admin") return crumbs;

  const ADMIN_ROUTES: Record<string, string> = {
    "/admin/units": t("breadcrumb_units"),
    "/admin/sections": t("breadcrumb_sections"),
    "/admin/moderation": t("breadcrumb_moderation"),
    "/admin/onboard": t("breadcrumb_onboard"),
    "/admin/admins": t("breadcrumb_admins"),
    "/admin/public-page": t("breadcrumb_public_page"),
  };

  if (ADMIN_ROUTES[pathname]) {
    crumbs.push({ href: pathname, label: ADMIN_ROUTES[pathname] });
  }

  return crumbs;
}
