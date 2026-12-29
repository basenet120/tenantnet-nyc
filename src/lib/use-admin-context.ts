"use client";

import { useMemo } from "react";
import { TENANT_REP, builtInRole, isPermission, type Access, type Permission } from "./permissions";
import { useBrowserValue } from "./use-browser-value";

// The admin layout writes both attributes on the element that wraps every admin page.
const adminAttribute = (name: string) => document.querySelector("[data-admin-access]")?.getAttribute(name) ?? null;

// What a page shows until it has read the attribute: the links a tenant rep had before
// roles could be given, as before. The server draws that for whoever asks for the page, so
// the links to the page where roles are given, to the one where the public page is opened and
// to the private messages are not among them: each is drawn once the page has read that its
// reader may use it. It is the navigation only: the routes behind every link ask the session.
const tenantRep = builtInRole(TENANT_REP);
const DRAWN_ONCE_READ: readonly Permission[] = ["assign_roles", "public_page", "messages"];
export const ACCESS_UNTIL_READ: Access = {
  type: "admin",
  side: tenantRep.side,
  permissions: tenantRep.permissions.filter((permission) => !DRAWN_ONCE_READ.includes(permission)),
};

/** What the layout wrote, read as an Access: anything else in it is not one. */
function readAccess(written: string | null): Access {
  if (written === null) return ACCESS_UNTIL_READ;
  try {
    const { side, permissions } = JSON.parse(written) as { side?: unknown; permissions?: unknown };
    if ((side !== "tenant" && side !== "management") || !Array.isArray(permissions)) return null;
    return { type: "admin", side, permissions: permissions.filter(isPermission) };
  } catch {
    return null;
  }
}

/**
 * Who is looking at a building's admin page, for its navigation: the side and permissions
 * of their role, the building's name, and how many buildings the account has a role in.
 */
export function useAdminContext() {
  const written = useBrowserValue(() => adminAttribute("data-admin-access"), null);
  const buildingName = useBrowserValue(() => adminAttribute("data-admin-building"), null);
  const buildings = useBrowserValue(() => Number(adminAttribute("data-admin-buildings")) || 0, 0);
  const access = useMemo(() => readAccess(written), [written]);

  return { access, buildingName: buildingName || undefined, buildings };
}
