import { describe, expect, it } from "vitest";
import DashboardPage from "@/app/dashboard/page";
import { adminNavItems } from "@/components/admin-nav";
import { footerLinks } from "@/components/app-footer";
import { buildBreadcrumb } from "@/components/breadcrumb";
import { createAdmin, createBuilding, createUnit } from "./helpers/factories";
import { pageText } from "./helpers/page";
import { signInAsAdmin, signInAsUnit } from "./helpers/session";
import { accessFor } from "./helpers/viewers";

// Where the sent reports (/reports) and the document vault (/vault) are linked from. A
// management rep has no sent reports and is not told the page exists, so no link to it may
// reach one. The vault is one page for every role: a management rep reads there the
// documents shared with it. What each page answers is in reports.test.ts and vault.test.ts.

const PAGES = ["/reports", "/vault"];

describe("the dashboard", () => {
  const linked = async () => {
    const words = pageText(await DashboardPage()).split(" ");
    return PAGES.filter((href) => words.includes(href));
  };

  it("links a unit to its sent reports and to the vault", async () => {
    const building = await createBuilding();
    await signInAsUnit(await createUnit(building.id));

    expect(await linked()).toEqual(["/reports", "/vault"]);
  });

  it.each(["tenant_rep", "system_admin"] as const)("links a %s to the building's sent reports and to the vault", async (role) => {
    const building = await createBuilding();
    await signInAsAdmin(await createAdmin(role, role === "system_admin" ? null : building.id), building.id);

    expect(await linked()).toEqual(["/reports", "/vault"]);
  });

  it("links a management rep to the vault, and not to the sent reports", async () => {
    const building = await createBuilding();
    await signInAsAdmin(await createAdmin("mgmt_rep", building.id));

    expect(await linked()).toEqual(["/vault"]);
  });
});

describe("the navigation of a building's admin pages", () => {
  const hrefs = (role: "tenant_rep" | "mgmt_rep" | "system_admin") => adminNavItems(accessFor(role)).map((item) => item.href);

  it("has the sent reports and the vault for the tenant rep", () => {
    // Since phases B7 and B12 the row ends with the page where roles are given and the public page, for whoever
    // gives them, and since phase B14 it has the private messages, for whoever takes part in them.
    expect(hrefs("tenant_rep")).toEqual(["/admin", "/admin/units", "/admin/moderation", "/admin/notifications", "/audit-log", "/reports", "/messages", "/vault", "/admin/admins", "/admin/public-page"]);
  });

  it("has them for a system admin, who has no notification settings", () => {
    expect(hrefs("system_admin")).toEqual(["/admin", "/admin/units", "/admin/moderation", "/audit-log", "/reports", "/vault", "/admin/admins", "/admin/public-page"]);
  });

  it("has the vault for a management rep, and neither the sent reports nor the audit log", () => {
    expect(hrefs("mgmt_rep")).toEqual(["/admin", "/admin/notifications", "/vault"]);
  });

  it("has nothing for a role it does not know", () => {
    expect(adminNavItems("board_member" as never).map((item) => item.href)).toEqual([]);
  });
});

describe("the breadcrumb", () => {
  const trail = (pathname: string) => buildBreadcrumb(pathname, (key: string) => key).map(({ href, label }) => `${label} ${href}`);

  it("names the list of sent reports and the vault", () => {
    expect(trail("/reports")).toEqual(["nav_dashboard /dashboard", "reports_title /reports"]);
    expect(trail("/vault")).toEqual(["nav_dashboard /dashboard", "vault_title /vault"]);
  });

  it("puts one sent report under the list it is on", () => {
    expect(trail("/reports/some-id")).toEqual(["nav_dashboard /dashboard", "reports_title /reports", "breadcrumb_report /reports/some-id"]);
  });
});

describe("the footer", () => {
  // Four items take 328 of the 375 pixels of a phone's width: a fifth does not fit. The two
  // pages are linked from the dashboard instead. Look at a phone before adding one here.
  it.each(["unit", "tenant_rep", "mgmt_rep", "system_admin"] as const)("has no item for the sent reports or the vault, for a %s", (role) => {
    const footer = footerLinks("/dashboard", accessFor(role), (key) => key).map((link) => link.href);

    expect(footer.filter((href) => PAGES.includes(href))).toEqual([]);
    expect(footer.length).toBeLessThanOrEqual(4);
  });
});
