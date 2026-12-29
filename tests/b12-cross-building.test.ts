import { describe, expect, it } from "vitest";
import SettingsPage from "@/app/admin/public-page/page";
import { PUT } from "@/app/api/admin/public-page/route";
import PublicBuildingPage from "@/app/building/[slug]/page";
import { prisma } from "@/lib/db";
import { CALLERS, changesMadeBy, expectNothingOfOther, fromOther, twoBuildings, type Fixture } from "./helpers/cross-building";
import { NOT_FOUND, redirectTo } from "./helpers/page";
import { apiRequest } from "./helpers/request";

// What phase B12 added, asked about another building: opening and closing a public page,
// and the page of a building that opened none. Both have the same management company here,
// which is what could bring the other one in.

async function fixture() {
  const f = await twoBuildings();
  await prisma.building.update({ where: { id: f.home.building.id }, data: { managementCompany: f.other.building.managementCompany } });
  return f;
}

const slugOf = async (f: Fixture, which: "home" | "other") => (await prisma.building.findUniqueOrThrow({ where: { id: f[which].building.id } })).publicSlug;

const MAY = { unit: false, tenantRep: true, mgmtRep: false, systemAdmin: true };

describe.each(CALLERS)("the public page of another building, for $who", ({ caller }) => {
  it.each([[true], [false]])("is not changed by a building named in the request (open: %s)", async (open) => {
    const f = await fixture();
    // The way it is not asked to be, so that a change would show.
    await prisma.building.updateMany({ data: { publicSlug: null } });
    if (!open) await prisma.building.update({ where: { id: f.other.building.id }, data: { publicSlug: "other-page" } });
    await f.signInAs[caller]();
    const id = f.other.building.id;

    const { response, changes } = await changesMadeBy(() =>
      PUT(apiRequest(`/api/admin/public-page?buildingId=${id}`, { method: "PUT", body: { open, buildingId: id, building_id: id, slug: "other-page" } })),
    );

    expect(response.status).toBe(MAY[caller] ? 200 : { unit: 401, mgmtRep: 403 }[caller as "unit" | "mgmtRep"]);
    expect(fromOther(await response.text(), f)).toEqual([]);
    expect(changes.filter(({ row }) => row.id === id || row.building_id === id)).toEqual([]);
    expect(await slugOf(f, "other")).toBe(open ? null : "other-page");
    expect(await slugOf(f, "home")).toBe(open && MAY[caller] ? "1-home-street-10027" : null);
  });

  it("is not on the page where the own building's is opened", async () => {
    const f = await fixture();
    await f.signInAs[caller]();

    if (caller === "unit") await expect(SettingsPage()).rejects.toMatchObject(redirectTo("/admin/login"));
    else if (caller === "mgmtRep") await expect(SettingsPage()).rejects.toMatchObject(NOT_FOUND);
    else {
      // The company is the own building's too, so its own name is not a sign of the other.
      await prisma.building.update({ where: { id: f.home.building.id }, data: { managementCompany: "Same Realty" } });
      await prisma.building.update({ where: { id: f.other.building.id }, data: { managementCompany: "Same Realty" } });
      expect(await expectNothingOfOther(f, () => SettingsPage())).toContain("Home House");
    }
  });

  it("is not there while it is closed, and does not show on the own building's page", async () => {
    const f = await fixture();
    await prisma.building.update({ where: { id: f.home.building.id }, data: { publicSlug: "home" } });
    await f.signInAs[caller]();
    const visit = (slug: string) => PublicBuildingPage({ params: Promise.resolve({ slug }) });

    await expect(visit("9-otherside-avenue-10027")).rejects.toMatchObject(NOT_FOUND);
    await expect(visit(f.other.building.id)).rejects.toMatchObject(NOT_FOUND);
    expect(await expectNothingOfOther(f, () => visit("home"))).toContain("Home House");
  });
});
