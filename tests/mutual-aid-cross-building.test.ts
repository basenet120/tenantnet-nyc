import { describe, expect, it } from "vitest";
import { DELETE as removeResource, PUT as changeResource } from "@/app/api/admin/resources/[id]/route";
import { POST as addResource } from "@/app/api/admin/resources/route";
import { PUT as updateSection } from "@/app/api/admin/sections/route";
import { DELETE as removeListing } from "@/app/api/admin/skills/[id]/route";
import { PUT as saveListing } from "@/app/api/skills/route";
import ResourcesPage from "@/app/mutual-aid/resources/page";
import SkillsPage from "@/app/mutual-aid/skills/page";
import SectionFeedPage from "@/app/section/[slug]/page";
import { prisma } from "@/lib/db";
import { BY_ADMINS, CALLERS, MARK, changesMadeBy, expectNothingOfOther, expectOutOfReach, fromOther, twoBuildings, type Attempt } from "./helpers/cross-building";
import { createPost, createSection } from "./helpers/factories";
import { createLocalResource, createSkillListing } from "./helpers/mutual-aid";
import { NOT_FOUND } from "./helpers/page";
import { apiRequest } from "./helpers/request";

// Phase B11, asked about from another building (tests/helpers/cross-building.ts): the
// mutual-aid kind of section, the skills directory and the list of local resources. What
// each role sees inside its own building is in the other tests/mutual-aid-*.test.ts files.

const HOME_NOTE = "Home electrician, evenings";
const HOME_RESOURCE = "Home laundromat";
const HOME_OFFER = "Home spare fan";

/** The two buildings, each with a mutual-aid section, an entry in the directory and a list. */
async function twoBuildingsWithMutualAid() {
  const f = await twoBuildings();
  const mutualAid = { slug: "mutual-aid", mutualAid: true, tenantOnly: true };
  const homeAid = await createSection(f.home.building.id, { ...mutualAid, name: "Home mutual aid" });
  await createPost(homeAid, { unitId: f.home.unit.id, title: HOME_OFFER });
  const homeListing = await createSkillListing(f.home.unit, { skills: ["electrical"], note: HOME_NOTE });
  const homeResource = await createLocalResource(f.home.building.id, { name: HOME_RESOURCE });

  // The same slug as at home: a slug is unique within a building only.
  const aid = await createSection(f.other.building.id, { ...mutualAid, name: `${MARK} mutual aid`, description: `${MARK} neighbors` });
  const offer = await createPost(aid, { unitId: f.other.unit.id, title: `${MARK} spare crib`, body: `${MARK} offer body` });
  const listing = await createSkillListing(f.other.unit, { skills: ["legal"], note: `${MARK} housing lawyer` });
  const resource = await createLocalResource(f.other.building.id, {
    name: `${MARK} locksmith`,
    description: `${MARK} takes cash`,
    phone: "212-555-0177",
    address: `12 ${MARK} Avenue`,
    url: "https://otherside.example.test/",
  });
  f.other.ids.push(aid.id, offer.id, listing.id, resource.id);

  return { ...f, home: { ...f.home, aid: homeAid, listing: homeListing, resource: homeResource }, other: { ...f.other, aid, offer, listing, resource } };
}

type Fixture = Awaited<ReturnType<typeof twoBuildingsWithMutualAid>>;

const withId = (id: string) => ({ params: Promise.resolve({ id }) });
const putSection = (body: unknown) => updateSection(apiRequest("/api/admin/sections", { method: "PUT", body }));

// expectOutOfReach() hands a request the fixture of the helper; these read this file's own.
const attempt = (name: string, request: (f: Fixture) => Promise<Response>): Attempt => ({
  attempt: name,
  request: (f) => request(f as Fixture),
  status: BY_ADMINS,
});

const ATTEMPTS: Attempt[] = [
  attempt("DELETE /api/admin/skills/[id] on an entry in its directory", (f) =>
    removeListing(apiRequest("/api/admin/skills/x", { method: "DELETE" }), withId(f.other.listing.id)),
  ),
  attempt("PUT /api/admin/resources/[id] on an entry in its list", (f) =>
    changeResource(apiRequest("/api/admin/resources/x", { method: "PUT", body: { name: "Mine now" } }), withId(f.other.resource.id)),
  ),
  attempt("DELETE /api/admin/resources/[id] on an entry in its list", (f) =>
    removeResource(apiRequest("/api/admin/resources/x", { method: "DELETE" }), withId(f.other.resource.id)),
  ),
  attempt("PUT /api/admin/sections making one of its sections a mutual-aid section", (f) => putSection({ id: f.other.ownSection.id, mutualAid: true })),
  attempt("PUT /api/admin/sections making its mutual-aid section an ordinary one", (f) => putSection({ id: f.other.aid.id, mutualAid: false })),
];

describe.each(CALLERS)("the mutual aid of another building, for $who", ({ caller }) => {
  it.each(ATTEMPTS)("is out of reach of $attempt", async (attempt) => {
    const f = await twoBuildingsWithMutualAid();
    await expectOutOfReach(f, caller, attempt);
  });

  it("is neither read nor shown by the skills directory", async () => {
    const f = await twoBuildingsWithMutualAid();
    await f.signInAs[caller]();

    // A management rep has no such page, in its own building or any other.
    if (caller === "mgmtRep") return expect(SkillsPage()).rejects.toMatchObject(NOT_FOUND);
    expect(await expectNothingOfOther(f, () => SkillsPage())).toContain(HOME_NOTE);
  });

  it("is neither read nor shown by the list of local resources", async () => {
    const f = await twoBuildingsWithMutualAid();
    await f.signInAs[caller]();

    if (caller === "mgmtRep") return expect(ResourcesPage()).rejects.toMatchObject(NOT_FOUND);
    expect(await expectNothingOfOther(f, () => ResourcesPage())).toContain(HOME_RESOURCE);
  });

  it("is neither read nor shown by the mutual-aid section of the caller's own building", async () => {
    const f = await twoBuildingsWithMutualAid();
    await f.signInAs[caller]();
    const page = () => SectionFeedPage({ params: Promise.resolve({ slug: "mutual-aid" }), searchParams: Promise.resolve({}) });

    if (caller === "mgmtRep") return expect(page()).rejects.toMatchObject(NOT_FOUND);
    expect(await expectNothingOfOther(f, page)).toContain(HOME_OFFER);
  });
});

describe("a request that names another building", () => {
  it("saves a unit's entry in the directory under its own unit and building all the same", async () => {
    const f = await twoBuildingsWithMutualAid();
    await f.signInAs.unit();

    const { response, changes } = await changesMadeBy(() =>
      saveListing(apiRequest("/api/skills", { method: "PUT", body: { skills: ["plumbing"], note: "Leaks", unitId: f.other.unit.id, buildingId: f.other.building.id, id: f.other.listing.id } })),
    );

    expect(response.status).toBe(200);
    expect(fromOther(await response.text(), f)).toEqual([]);
    expect(changes.map(({ table, change, row }) => [table, change, row.id, row.building_id])).toEqual([["skill_listings", "changed", f.home.listing.id, f.home.building.id]]);
  });

  it("adds an entry to the list of the admin's own building all the same", async () => {
    const f = await twoBuildingsWithMutualAid();
    await f.signInAs.tenantRep();

    const { response, changes } = await changesMadeBy(() =>
      addResource(apiRequest("/api/admin/resources", { body: { name: "Hardware store", buildingId: f.other.building.id, id: f.other.resource.id } })),
    );

    expect(response.status).toBe(201);
    expect(fromOther(await response.text(), f)).toEqual([]);
    expect(changes.filter(({ table }) => table === "local_resources").map(({ change, row }) => [change, row.building_id])).toEqual([["added", f.home.building.id]]);
    expect(await prisma.localResource.count({ where: { buildingId: f.other.building.id } })).toBe(1);
  });
});
