import { describe, expect, it } from "vitest";
import { POST as onboard } from "@/app/api/admin/system/onboard/route";
import { POST as adminLogin } from "@/app/api/auth/admin/route";
import { prisma } from "@/lib/db";
import { cheapPasswordHashing } from "./helpers/accounts";
import { createAdmin, createBuilding, createSection, createUnit } from "./helpers/factories";
import { adminsAsBefore } from "./helpers/admins";
import { apiRequest } from "./helpers/request";
import { signInAsAdmin, signOut } from "./helpers/session";

cheapPasswordHashing();

function onboardRequest(address: string, tenantRepEmail: unknown, tenantRep: Record<string, unknown> = {}) {
  return apiRequest("/api/admin/system/onboard", {
    body: {
      address,
      borough: "manhattan",
      zip: "10027",
      floors: 2,
      totalUnits: 4,
      tenantRepEmail,
      tenantRepPassword: "a-test-password",
      ...tenantRep,
    },
  });
}

describe("onboarding", () => {
  it("gives a second building the same unit labels and sections as the first", async () => {
    await signInAsAdmin(await createAdmin("system_admin", null));

    const first = await onboard(onboardRequest("1 First Street", "rep-one@example.test"));
    const second = await onboard(onboardRequest("2 Second Street", "rep-two@example.test"));

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    const { buildingId } = await second.json();
    const units = await prisma.unit.findMany({ where: { buildingId }, orderBy: { label: "asc" } });
    expect(units.map((unit) => unit.label)).toEqual(["1A", "1B", "2A", "2B"]);
    expect(await prisma.section.count({ where: { buildingId, slug: "maintenance" } })).toBe(1);
  });

  it("stores the tenant rep's address in lowercase, so they can sign in however they type it", async () => {
    await signInAsAdmin(await createAdmin("system_admin", null));

    const response = await onboard(onboardRequest("4 Fourth Street", "  New.Rep@Example.TEST ", { tenantRepName: " Robin Rep " }));

    expect(response.status).toBe(200);
    const { buildingId } = await response.json();
    expect((await adminsAsBefore()).find((admin) => admin.buildingId === buildingId)).toMatchObject({
      email: "new.rep@example.test",
      name: "Robin Rep",
      role: "tenant_rep",
    });
    signOut();
    const login = await adminLogin(
      apiRequest("/api/auth/admin", { body: { email: "NEW.REP@example.test", password: "a-test-password" } }),
    );
    expect(await login.json()).toEqual({ success: true, role: "tenant_rep" });
  });

  // Before phase B7 an address that had an admin account was refused (409) and nothing was
  // created. One account can now have a role in several buildings: the account becomes the
  // new building's tenant rep as well. tests/b7-buildings.test.ts has the rest.
  it.each([
    ["the same address", "taken@example.test"],
    ["the same address in other letter case", "Taken@Example.Test"],
  ])("makes no second account when the tenant rep is given %s as an admin already has", async (_case, email) => {
    const existing = await createBuilding();
    const taken = await createAdmin("mgmt_rep", existing.id, { email: "taken@example.test" });
    await signInAsAdmin(await createAdmin("system_admin", null));

    const response = await onboard(onboardRequest("5 Fifth Street", email));

    expect(response.status).toBe(200);
    expect(await prisma.building.count()).toBe(2);
    expect(await prisma.admin.count()).toBe(2);
    const { buildingId } = await response.json();
    expect(await prisma.adminMembership.findMany({ where: { adminId: taken.id }, orderBy: { createdAt: "asc" }, select: { buildingId: true, builtIn: true } })).toEqual([
      { buildingId: existing.id, builtIn: "mgmt_rep" },
      { buildingId, builtIn: "tenant_rep" },
    ]);
  });

  it("creates nothing when the tenant rep is given the address of a system admin", async () => {
    await createAdmin("system_admin", null, { email: "taken@example.test" });
    await signInAsAdmin(await createAdmin("system_admin", null));

    const response = await onboard(onboardRequest("5 Fifth Street", "Taken@example.test"));

    expect(response.status).toBe(409);
    expect(await prisma.building.count()).toBe(0);
  });

  it.each([
    ["an address with no @", "rep.example.test", {}],
    ["a display name", "Rep <rep@example.test>", {}],
    ["two addresses", "rep@example.test,other@example.test", {}],
    ["an address that is not text", { address: "rep@example.test" }, {}],
    ["a name of 101 characters", "rep@example.test", { tenantRepName: "n".repeat(101) }],
    ["a name that is not text", "rep@example.test", { tenantRepName: 7 }],
    ["a password of 7 characters", "rep@example.test", { tenantRepPassword: "1234567" }],
    ["a password of 129 characters", "rep@example.test", { tenantRepPassword: "p".repeat(129) }],
    ["a password that is not text", "rep@example.test", { tenantRepPassword: 12345678 }],
  ])("creates nothing when the tenant rep is given %s", async (_case, email, tenantRep) => {
    await signInAsAdmin(await createAdmin("system_admin", null));

    const response = await onboard(onboardRequest("6 Sixth Street", email, tenantRep));

    expect(response.status).toBe(400);
    expect(await prisma.building.count()).toBe(0);
    expect(await prisma.admin.count()).toBe(1);
  });

  it("answers a body that is not JSON with 400", async () => {
    await signInAsAdmin(await createAdmin("system_admin", null));

    const response = await onboard(
      apiRequest("/api/admin/system/onboard", { method: "POST", headers: { "content-type": "application/json" } }),
    );

    expect(response.status).toBe(400);
    expect(await prisma.building.count()).toBe(0);
  });

  it("is refused for a tenant rep", async () => {
    const building = await createBuilding();
    await signInAsAdmin(await createAdmin("tenant_rep", building.id));

    const response = await onboard(onboardRequest("3 Third Street", "rep-three@example.test"));

    expect(response.status).toBe(401);
    expect(await prisma.building.count()).toBe(1);
  });
});

describe("unit labels and section slugs", () => {
  it("cannot repeat inside one building", async () => {
    const building = await createBuilding();
    await createUnit(building.id, { label: "1A" });
    await createSection(building.id, { slug: "maintenance" });

    await expect(createUnit(building.id, { label: "1A" })).rejects.toMatchObject({ code: "P2002" });
    await expect(createSection(building.id, { slug: "maintenance" })).rejects.toMatchObject({ code: "P2002" });
  });
});
