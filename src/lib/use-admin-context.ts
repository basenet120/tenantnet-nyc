"use client";

import { useBrowserValue } from "./use-browser-value";

// The admin layout writes both attributes on the element that wraps every admin page.
const adminAttribute = (name: string) => document.querySelector("[data-admin-role]")?.getAttribute(name) ?? null;

export function useAdminContext() {
  const role = useBrowserValue(() => adminAttribute("data-admin-role"), null) ?? "tenant_rep";
  const buildingName = useBrowserValue(() => adminAttribute("data-admin-building"), null);

  return { role, buildingName: buildingName || undefined };
}
