import { describe, expect, it } from "vitest";
import AdminNotificationsPage from "@/app/admin/notifications/page";
import { PATCH as saveSettings } from "@/app/api/admin/notification-settings/route";
import { createAdmin, createBuilding, createSection, createUnit } from "./helpers/factories";
import { adminAsBefore } from "./helpers/admins";
import { elementsNamed, redirectTo } from "./helpers/page";
import { apiRequest } from "./helpers/request";
import { signInAsAdmin, signInAsUnit } from "./helpers/session";

const save = (body: unknown) => saveSettings(apiRequest("/api/admin/notification-settings", { method: "PATCH", body }));

// The settings are kept with the role the admin has in its building.
const settingsOf = async (admin: { id: string }) => {
  const { autoForwardPosts, autoForwardSections, notifyDigest } = await adminAsBefore(admin.id);
  return { autoForwardPosts, autoForwardSections, notifyDigest };
};

const OFF = { autoForwardPosts: false, autoForwardSections: [], notifyDigest: false };

describe("PATCH /api/admin/notification-settings", () => {
  it.each(["tenant_rep", "mgmt_rep"] as const)("saves the settings of the %s who is signed in", async (role) => {
    const building = await createBuilding();
    const section = await createSection(building.id);
    const admin = await createAdmin(role, building.id);
    await signInAsAdmin(admin);

    const response = await save({ autoForwardPosts: true, autoForwardSections: [section.id], notifyDigest: true });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ autoForwardPosts: true, autoForwardSections: [section.id], notifyDigest: true });
    expect(await settingsOf(admin)).toEqual({ autoForwardPosts: true, autoForwardSections: [section.id], notifyDigest: true });
  });

  it("changes only the caller's own settings, whoever the body names", async () => {
    const building = await createBuilding();
    const admin = await createAdmin("tenant_rep", building.id);
    const colleague = await createAdmin("tenant_rep", building.id);
    const mgmtRep = await createAdmin("mgmt_rep", building.id);
    await signInAsAdmin(mgmtRep);

    const response = await save({ id: admin.id, adminId: colleague.id, email: "elsewhere@example.test", role: "tenant_rep", notifyDigest: true });

    expect(response.status).toBe(200);
    expect(await settingsOf(mgmtRep)).toEqual({ ...OFF, notifyDigest: true });
    expect(await settingsOf(admin)).toEqual(OFF);
    expect(await settingsOf(colleague)).toEqual(OFF);
    expect(await adminAsBefore(mgmtRep.id)).toMatchObject({ email: mgmtRep.email, role: "mgmt_rep" });
  });

  it("changes only the settings it is given", async () => {
    const building = await createBuilding();
    const section = await createSection(building.id);
    const admin = await createAdmin("tenant_rep", building.id, { autoForwardPosts: true, autoForwardSections: [section.id] });
    await signInAsAdmin(admin);

    await save({ notifyDigest: true });

    expect(await settingsOf(admin)).toEqual({ autoForwardPosts: true, autoForwardSections: [section.id], notifyDigest: true });
  });

  it("takes each section once, and an empty list for every section", async () => {
    const building = await createBuilding();
    const section = await createSection(building.id);
    const admin = await createAdmin("tenant_rep", building.id);
    await signInAsAdmin(admin);

    await save({ autoForwardSections: [section.id, section.id] });
    expect((await settingsOf(admin)).autoForwardSections).toEqual([section.id]);

    await save({ autoForwardSections: [] });
    expect((await settingsOf(admin)).autoForwardSections).toEqual([]);
  });

  it.each([
    ["a section of another building", async () => ({ autoForwardSections: [(await createSection((await createBuilding()).id)).id] })],
    ["a section that does not exist", async () => ({ autoForwardSections: ["no-such-section"] })],
    ["sections that are not a list", async () => ({ autoForwardSections: "all" })],
    ["a section that is not text", async () => ({ autoForwardSections: [{ id: "x" }] })],
    ["a switch that is not true or false", async () => ({ autoForwardPosts: "yes" })],
    ["a digest switch that is not true or false", async () => ({ autoForwardPosts: true, notifyDigest: 1 })],
  ])("refuses %s, and saves nothing", async (_, bad) => {
    const building = await createBuilding();
    const admin = await createAdmin("tenant_rep", building.id);
    await signInAsAdmin(admin);

    // The valid change sent alongside the bad one is not saved either.
    const response = await save({ notifyDigest: true, ...(await bad()) });

    expect(response.status).toBe(400);
    expect(await settingsOf(admin)).toEqual(OFF);
  });

  it.each([
    ["nothing", {}],
    ["only settings that do not exist", { notifyEverything: true }],
    ["a list", [true]],
  ])("refuses a body with %s to change", async (_, body) => {
    const building = await createBuilding();
    await signInAsAdmin(await createAdmin("tenant_rep", building.id));

    expect((await save(body)).status).toBe(400);
  });

  it("refuses a body that is not JSON", async () => {
    const building = await createBuilding();
    await signInAsAdmin(await createAdmin("tenant_rep", building.id));

    const response = await saveSettings(apiRequest("/api/admin/notification-settings", { method: "PATCH" }));

    expect(response.status).toBe(400);
  });

  it("refuses a system admin, whose account belongs to no building and so would be sent nothing", async () => {
    const building = await createBuilding();
    const systemAdmin = await createAdmin("system_admin", null);
    await signInAsAdmin(systemAdmin, building.id);

    const response = await save({ autoForwardPosts: true, notifyDigest: true });

    expect(response.status).toBe(400);
    expect(await settingsOf(systemAdmin)).toEqual(OFF);
  });

  it("is refused for a tenant and without a session", async () => {
    const building = await createBuilding();
    const admin = await createAdmin("tenant_rep", building.id);

    expect((await save({ notifyDigest: true })).status).toBe(401);
    await signInAsUnit(await createUnit(building.id));
    expect((await save({ notifyDigest: true })).status).toBe(401);
    expect(await settingsOf(admin)).toEqual(OFF);
  });
});

describe("the admin notifications page", () => {
  it("hands the form the admin's own settings and the sections of their building", async () => {
    const building = await createBuilding();
    const first = await createSection(building.id, { name: "Maintenance", sortOrder: 1 });
    const second = await createSection(building.id, { name: "Bulletins", sortOrder: 2 });
    await createSection((await createBuilding()).id, { name: "Another building's section" });
    await createAdmin("tenant_rep", building.id, { autoForwardPosts: true, notifyDigest: true });
    await signInAsAdmin(await createAdmin("mgmt_rep", building.id, { autoForwardSections: [second.id] }));

    const page = await AdminNotificationsPage();

    expect(elementsNamed(page, "AdminNotificationSettings")).toEqual([
      {
        initial: { autoForwardPosts: false, autoForwardSections: [second.id], notifyDigest: false },
        sections: [
          { id: first.id, name: "Maintenance" },
          { id: second.id, name: "Bulletins" },
        ],
      },
    ]);
  });

  it("shows no form to a system admin, whose account belongs to no building", async () => {
    const building = await createBuilding();
    await createSection(building.id);
    await signInAsAdmin(await createAdmin("system_admin", null), building.id);

    const page = await AdminNotificationsPage();

    expect(elementsNamed(page, "AdminNotificationSettings")).toEqual([]);
  });

  it("sends a tenant and a signed-out visitor to the admin sign-in", async () => {
    await expect(AdminNotificationsPage()).rejects.toMatchObject(redirectTo("/admin/login"));
    await signInAsUnit(await createUnit((await createBuilding()).id));
    await expect(AdminNotificationsPage()).rejects.toMatchObject(redirectTo("/admin/login"));
  });
});
