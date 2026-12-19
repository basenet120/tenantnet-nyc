import { describe, expect, it } from "vitest";
import { POST as onboard } from "@/app/api/admin/system/onboard/route";
import { prisma } from "@/lib/db";
import { createAdmin, createBuilding, createSection, createUnit } from "./helpers/factories";
import { apiRequest } from "./helpers/request";
import { signInAsAdmin } from "./helpers/session";

function onboardRequest(address: string, tenantRepEmail: string) {
  return apiRequest("/api/admin/system/onboard", {
    body: { address, borough: "manhattan", zip: "10027", floors: 2, totalUnits: 4, tenantRepEmail, tenantRepPassword: "a-test-password" },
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
