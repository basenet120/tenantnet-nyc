import { describe, expect, it, vi } from "vitest";

// The font loaders exist only once Next.js has compiled the layout.
vi.mock("next/font/google", () => ({ DM_Sans: () => ({ variable: "" }), Archivo_Black: () => ({ variable: "" }) }));

import RootLayout from "@/app/layout";
import { footerLinks } from "@/components/app-footer";
import { createAdmin, createBuilding, createUnit } from "./helpers/factories";
import { elementsNamed } from "./helpers/page";
import { signInAsAdmin, signInAsUnit } from "./helpers/session";
import { accessFor } from "./helpers/viewers";

// The footer is a Client Component, which Vitest cannot render. Which links it lists is
// decided by footerLinks(), which it can call.
type FooterRole = "unit" | "tenant_rep" | "mgmt_rep" | "system_admin";
const links = (pathname: string, role: FooterRole | null) => footerLinks(pathname, role && accessFor(role), (key) => key).map((link) => link.href);

// What each role's requests are answered with is in the routes' own tests: a management rep
// is refused by the APIs behind /admin/moderation and /admin/units, and by POST /api/posts.
describe("the footer on a building's admin pages", () => {
  it.each(["tenant_rep", "system_admin"] as const)("lists moderation and units for a %s", (role) => {
    expect(links("/admin", role)).toEqual(["/admin", "/admin/moderation", "/admin/units", "/settings"]);
    expect(links("/admin/moderation", role)).toEqual(["/admin", "/admin/moderation", "/admin/units", "/settings"]);
  });

  it("lists neither for a management rep", () => {
    expect(links("/admin", "mgmt_rep")).toEqual(["/admin", "/settings"]);
    expect(links("/admin/notifications", "mgmt_rep")).toEqual(["/admin", "/settings"]);
  });
});

describe("the footer on the tenant pages", () => {
  it.each(["unit", "tenant_rep", "system_admin"] as const)("lists the new-post page and the audit log for a %s", (role) => {
    expect(links("/dashboard", role)).toEqual(["/dashboard", "/new-post", "/audit-log", "/settings"]);
    expect(links("/audit-log", role)).toEqual(["/dashboard", "/new-post", "/audit-log", "/settings"]);
  });

  it("lists neither for a management rep, who cannot post and is not shown the log", () => {
    expect(links("/dashboard", "mgmt_rep")).toEqual(["/dashboard", "/settings"]);
    expect(links("/post/some-id", "mgmt_rep")).toEqual(["/dashboard", "/settings"]);
    expect(links("/settings", "mgmt_rep")).toEqual(["/dashboard", "/settings"]);
    expect(links("/audit-log", "mgmt_rep")).toEqual(["/dashboard", "/settings"]);
  });
});

describe("the footer on the system pages", () => {
  it("lists them for a system admin", () => {
    expect(links("/admin/system", "system_admin")).toEqual(["/admin/system", "/admin/system/buildings", "/admin/system/signups", "/settings"]);
  });

  it.each(["unit", "tenant_rep", "mgmt_rep"] as const)("lists none of them for a %s", (role) => {
    expect(links("/admin/system/buildings", role)).toEqual(["/settings"]);
  });
});

describe("the footer for a visitor with no session", () => {
  it.each(["/dashboard", "/new-post", "/audit-log", "/settings", "/admin", "/admin/units", "/admin/system", "/no-such-page"])("lists nothing on %s", (pathname) => {
    expect(links(pathname, null)).toEqual([]);
  });
});

// Who is looking comes from the session, read by the root layout on the server: a unit, or
// an admin with the side and the permissions of its role.
describe("the root layout", () => {
  const footerRole = async () => elementsNamed(await RootLayout({ children: null }), "AppFooter").map((props) => props.access);

  it("gives the footer no role for a visitor with no session, or a unit that has not registered", async () => {
    expect(await footerRole()).toEqual([null]);

    const building = await createBuilding();
    await signInAsUnit(await createUnit(building.id, { isRegistered: false }));
    expect(await footerRole()).toEqual([null]);
  });

  it("gives the footer the role of whoever is signed in", async () => {
    const building = await createBuilding();

    await signInAsUnit(await createUnit(building.id));
    expect(await footerRole()).toEqual([accessFor("unit")]);
    for (const role of ["tenant_rep", "mgmt_rep"] as const) {
      await signInAsAdmin(await createAdmin(role, building.id));
      expect(await footerRole()).toEqual([accessFor(role)]);
    }
    await signInAsAdmin(await createAdmin("system_admin", null), building.id);
    expect(await footerRole()).toEqual([accessFor("system_admin")]);
  });
});
