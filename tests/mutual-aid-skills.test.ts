import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import AdminDashboardPage from "@/app/admin/page";
import { DELETE as removeListing } from "@/app/api/admin/skills/[id]/route";
import { POST as rotateQrCode } from "@/app/api/admin/units/[id]/rotate/route";
import { DELETE as deleteOwnListing, PUT as saveListing } from "@/app/api/skills/route";
import DashboardPage from "@/app/dashboard/page";
import SkillsPage from "@/app/mutual-aid/skills/page";
import { appStrings } from "@/i18n/strings";
import { readAuditLog } from "@/lib/audit-log";
import { getSession } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { MUTUAL_AID_LIMITS, SKILLS } from "@/lib/mutual-aid-limits";
import { acceptAuditEntries, auditEntries, auditEntry, refuseAuditEntries } from "./helpers/audit-log";
import { everyRow, rowsChanged } from "./helpers/database";
import { createAdmin, createBuilding, createUnit } from "./helpers/factories";
import { createLocalResource, createSkillListing } from "./helpers/mutual-aid";
import { sentEmails } from "./helpers/outbox";
import { elementsNamed, NOT_FOUND, pageText, redirectTo, rowsReadBy } from "./helpers/page";
import { apiRequest } from "./helpers/request";
import { signInAsAdmin, signInAsUnit, signOut } from "./helpers/session";

// Phase B11: the skills directory. A household may list what it can help its neighbours
// with. Nothing is listed until it does, the entry is the household's and not the
// apartment's, it carries a unit label and what the household wrote and nothing from the
// account, and it is read by the tenant side of the building only: never by a management
// rep, and never by another building (tests/mutual-aid-cross-building.test.ts).

const { send, sendBatch } = vi.hoisted(() => ({ send: vi.fn(), sendBatch: vi.fn() }));
vi.mock("resend", () => ({
  Resend: class {
    emails = { send };
    batch = { send: sendBatch };
  },
}));

const OWN_NOTE = "Licensed electrician, evenings and weekends";
const NEIGHBOR_NOTE = "Night nurse, knock any time before noon";
const LAST_HOUSEHOLD_NOTE = "Tax returns, ask for the last tenant";
const RESOURCE_NAME = "Corner laundromat with same-day service";
const DAY = 24 * 60 * 60 * 1000;

/**
 * One building where two units are in the directory, one is not, and one holds the entry
 * of the household that lived there before its door code was rotated.
 */
async function scene() {
  const building = await createBuilding();
  const account = { firstName: "Firstname-Secret", lastName: "Lastname-Secret", phone: "212-555-0142" };
  const unit = await createUnit(building.id, { label: "1A", ...account, email: "one-a@example.test" });
  const neighbor = await createUnit(building.id, { label: "2B", ...account, email: "two-b@example.test" });
  const quiet = await createUnit(building.id, { label: "3C" });
  const moved = await createUnit(building.id, { label: "4D" });
  const tenantRep = await createAdmin("tenant_rep", building.id);
  const mgmtRep = await createAdmin("mgmt_rep", building.id);
  const systemAdmin = await createAdmin("system_admin", null);
  const listings = {
    own: await createSkillListing(unit, { skills: ["electrical", "repairs"], note: OWN_NOTE }),
    neighbors: await createSkillListing(neighbor, { skills: ["medical"], note: NEIGHBOR_NOTE }),
    lastHousehold: await createSkillListing(moved, { skills: ["paperwork"], note: LAST_HOUSEHOLD_NOTE, ownerSince: new Date(moved.qrTokenCreatedAt.getTime() - 30 * DAY) }),
  };
  await createLocalResource(building.id, { name: RESOURCE_NAME });
  const signInAs = {
    unit: () => signInAsUnit(unit),
    neighbor: () => signInAsUnit(neighbor),
    quiet: () => signInAsUnit(quiet),
    moved: () => signInAsUnit(moved),
    tenantRep: () => signInAsAdmin(tenantRep),
    mgmtRep: () => signInAsAdmin(mgmtRep),
    systemAdminInside: () => signInAsAdmin(systemAdmin, building.id),
    systemAdminOutside: () => signInAsAdmin(systemAdmin),
    nobody: async () => signOut(),
  };
  return { building, unit, neighbor, quiet, moved, tenantRep, mgmtRep, systemAdmin, listings, signInAs };
}

type Scene = Awaited<ReturnType<typeof scene>>;
type Viewer = keyof Scene["signInAs"];

const save = (body: unknown) => saveListing(apiRequest("/api/skills", { method: "PUT", body }));
const deleteOwn = () => deleteOwnListing();
const remove = (id: string) => removeListing(apiRequest(`/api/admin/skills/${id}`, { method: "DELETE" }), { params: Promise.resolve({ id }) });
const rotate = (id: string) => rotateQrCode(apiRequest(`/api/admin/units/${id}/rotate`, { method: "POST" }), { params: Promise.resolve({ id }) });
const listingOf = (unitId: string) => prisma.skillListing.findUnique({ where: { unitId } });

async function attempt(request: () => Promise<Response>) {
  const before = await everyRow();
  const response = await request();
  return { status: response.status, changes: rowsChanged(before, await everyRow()) };
}

// THE table: who is shown the directory, and what of it.
const READERS: { viewer: Viewer; who: string; own: { skills: string[]; note: string } | null | "no form"; removes: boolean }[] = [
  { viewer: "unit", who: "a unit that is in it", own: { skills: ["electrical", "repairs"], note: OWN_NOTE }, removes: false },
  { viewer: "neighbor", who: "another unit that is in it", own: { skills: ["medical"], note: NEIGHBOR_NOTE }, removes: false },
  { viewer: "quiet", who: "a unit that is not in it", own: null, removes: false },
  { viewer: "moved", who: "a unit whose last household was in it", own: null, removes: false },
  { viewer: "tenantRep", who: "the tenant rep", own: "no form", removes: true },
  { viewer: "systemAdminInside", who: "a system admin who has entered the building", own: "no form", removes: true },
];

describe.each(READERS)("the skills directory, for $who", ({ viewer, own, removes }) => {
  it("lists the households that added themselves, by unit, and nothing a household before them left", async () => {
    const w = await scene();
    await w.signInAs[viewer]();

    const page = await SkillsPage();
    const text = pageText(page);

    expect(text).toContain(OWN_NOTE);
    expect(text).toContain(NEIGHBOR_NOTE);
    expect(text).toContain("1A");
    expect(text).toContain("2B");
    expect(text).toContain(appStrings.skill_electrical);
    expect(text).toContain(appStrings.skill_medical);
    expect(text).not.toContain(LAST_HOUSEHOLD_NOTE);
    expect(text).not.toContain(appStrings.skill_paperwork);
  });

  it("carries nothing from an account: no name, no address, no phone number", async () => {
    const w = await scene();
    await w.signInAs[viewer]();

    const read = await rowsReadBy(() => SkillsPage());
    const text = pageText(await SkillsPage());

    for (const secret of ["Firstname-Secret", "Lastname-Secret", "212-555-0142", "one-a@example.test", "two-b@example.test"]) {
      expect(read).not.toContain(secret);
      expect(text).not.toContain(secret);
    }
  });

  it("says who is shown an entry, and offers the form to a unit and removal to an admin", async () => {
    const w = await scene();
    await w.signInAs[viewer]();

    const page = await SkillsPage();
    const forms = elementsNamed(page, "SkillListingForm");

    expect(pageText(page)).toContain(appStrings.skills_who_sees);
    expect(forms.map((form) => form.own)).toEqual(own === "no form" ? [] : [own]);
    expect(elementsNamed(page, "RemoveSkillListing").map((button) => button.id).sort()).toEqual(
      removes ? [w.listings.own.id, w.listings.neighbors.id].sort() : [],
    );
  });
});

describe("the skills directory, for everyone else", () => {
  it("is not there for a management rep, who reads nothing of it", async () => {
    const w = await scene();
    await w.signInAs.mgmtRep();

    await expect(SkillsPage()).rejects.toMatchObject(NOT_FOUND);
    const read = await rowsReadBy(() => SkillsPage().catch(() => null));
    expect(read).not.toContain(OWN_NOTE);
    expect(read).not.toContain(NEIGHBOR_NOTE);
    expect(read).not.toContain(w.listings.own.id);
  });

  it("sends a system admin who has entered no building to the system pages", async () => {
    const w = await scene();
    await w.signInAs.systemAdminOutside();

    await expect(SkillsPage()).rejects.toMatchObject(redirectTo("/admin/system"));
    expect(await rowsReadBy(() => SkillsPage().catch(() => null))).not.toContain(OWN_NOTE);
  });

  it("sends a signed-out visitor to the landing page", async () => {
    await scene();
    signOut();

    await expect(SkillsPage()).rejects.toMatchObject(redirectTo("/"));
  });

  it.each([
    ["the dashboard", () => DashboardPage()],
    ["the admin dashboard", () => AdminDashboardPage()],
  ])("is neither read nor counted by %s of a management rep, and neither is the list of resources", async (_page, page) => {
    const w = await scene();
    await w.signInAs.mgmtRep();

    const read = await rowsReadBy(page);
    const text = pageText(await page());

    for (const trace of [OWN_NOTE, NEIGHBOR_NOTE, w.listings.own.id, RESOURCE_NAME, "/mutual-aid/"]) {
      expect(read).not.toContain(trace);
      expect(text).not.toContain(trace);
    }
  });
});

describe("PUT /api/skills", () => {
  it("adds the entry of a unit that had none, under its own unit and building", async () => {
    const w = await scene();
    await w.signInAs.quiet();

    const response = await save({ skills: ["translation", "childcare"], note: "  Spanish and Portuguese  " });

    expect(response.status).toBe(200);
    expect(await listingOf(w.quiet.id)).toMatchObject({
      buildingId: w.building.id,
      unitId: w.quiet.id,
      ownerSince: w.quiet.qrTokenCreatedAt,
      skills: ["translation", "childcare"],
      note: "Spanish and Portuguese",
    });
    expect(pageText(await SkillsPage())).toContain("Spanish and Portuguese");
  });

  it("changes the entry a unit has, and leaves every other entry alone", async () => {
    const w = await scene();
    await w.signInAs.unit();
    const before = await everyRow();

    const response = await save({ skills: ["plumbing", "plumbing", "electrical"], note: "" });

    expect(response.status).toBe(200);
    // Each skill once, in the order of the list.
    expect(await listingOf(w.unit.id)).toMatchObject({ id: w.listings.own.id, skills: ["electrical", "plumbing"], note: "" });
    expect(rowsChanged(before, await everyRow()).map(({ table, change, row }) => [table, change, row.id])).toEqual([["skill_listings", "changed", w.listings.own.id]]);
  });

  it("takes the unit from the session, whatever unit or building the request names", async () => {
    const w = await scene();
    await w.signInAs.quiet();

    const response = await save({ skills: ["tech"], note: "Phones and routers", unitId: w.neighbor.id, buildingId: "another-building", ownerSince: "2020-01-01T00:00:00.000Z" });

    expect(response.status).toBe(200);
    expect(await listingOf(w.neighbor.id)).toMatchObject({ skills: ["medical"], note: NEIGHBOR_NOTE });
    expect(await listingOf(w.quiet.id)).toMatchObject({ buildingId: w.building.id, ownerSince: w.quiet.qrTokenCreatedAt, note: "Phones and routers" });
  });

  it.each([
    ["no list of skills", { note: "Just a note" }],
    ["skills that are not a list", { skills: "electrical" }],
    ["an empty list of skills", { skills: [] }],
    ["a skill that is not on the list", { skills: ["electrical", "lockpicking"] }],
    ["a skill that is not text", { skills: [7] }],
    ["more skills than there are", { skills: Array.from({ length: SKILLS.length + 1 }, () => "electrical") }],
    ["a note that is not text", { skills: ["electrical"], note: 5 }],
    ["a note that is too long", { skills: ["electrical"], note: "x".repeat(MUTUAL_AID_LIMITS.skillNote + 1) }],
    ["a note with a NUL character", { skills: ["electrical"], note: "evenings\0" }],
    ["a body that is a list", [["electrical"]]],
    ["no body at all", null],
  ])("refuses %s and changes nothing", async (_case, body) => {
    const w = await scene();
    await w.signInAs.unit();

    expect(await attempt(() => save(body))).toEqual({ status: 400, changes: [] });
  });

  it("takes a note of exactly the longest length", async () => {
    const w = await scene();
    await w.signInAs.unit();

    expect((await save({ skills: ["electrical"], note: "x".repeat(MUTUAL_AID_LIMITS.skillNote) })).status).toBe(200);
  });

  it.each([
    ["the tenant rep", "tenantRep" as const, 403],
    ["a management rep", "mgmtRep" as const, 403],
    ["a system admin who has entered the building", "systemAdminInside" as const, 403],
    ["a system admin who has entered no building", "systemAdminOutside" as const, 403],
    ["a signed-out visitor", "nobody" as const, 401],
  ])("lists nothing for %s: an entry is a unit's", async (_who, viewer, status) => {
    const w = await scene();
    await w.signInAs[viewer]();

    expect(await attempt(() => save({ skills: ["legal"], note: "Housing court" }))).toEqual({ status, changes: [] });
    expect(await attempt(deleteOwn)).toEqual({ status, changes: [] });
  });

  it("stops a unit that saves again and again", async () => {
    const w = await scene();
    await w.signInAs.unit();

    for (let saved = 0; saved < 30; saved++) {
      expect((await save({ skills: ["electrical"], note: `Version ${saved}` })).status).toBe(200);
    }
    const blocked = await save({ skills: ["electrical"], note: "One too many" });

    expect(blocked.status).toBe(429);
    expect(blocked.headers.get("Retry-After")).toMatch(/^\d+$/);
    expect(await listingOf(w.unit.id)).toMatchObject({ note: "Version 29" });
  });
});

describe("a new entry in the skills directory", () => {
  it("sends no email to anyone", async () => {
    // With a key, so that anything handed to the mail client would be seen.
    vi.stubEnv("RESEND_API_KEY", "re_test_key");
    vi.resetModules();
    const { PUT } = await import("@/app/api/skills/route");
    const w = await scene();
    await w.signInAs.quiet();

    const response = await PUT(apiRequest("/api/skills", { method: "PUT", body: { skills: ["legal"], note: "Housing court" } }));

    expect(response.status).toBe(200);
    expect(sentEmails(send, sendBatch)).toEqual([]);
  });
});

describe("DELETE /api/skills", () => {
  it("removes the entry of the unit that asks, and no other", async () => {
    const w = await scene();
    await w.signInAs.unit();
    const before = await everyRow();

    const response = await deleteOwn();

    expect(response.status).toBe(200);
    expect(rowsChanged(before, await everyRow()).map(({ table, change, row }) => [table, change, row.id])).toEqual([["skill_listings", "removed", w.listings.own.id]]);
    const text = pageText(await SkillsPage());
    expect(text).not.toContain(OWN_NOTE);
    expect(text).toContain(NEIGHBOR_NOTE);
  });

  it("answers the same for a unit that has no entry", async () => {
    const w = await scene();
    await w.signInAs.quiet();

    expect(await attempt(deleteOwn)).toEqual({ status: 200, changes: [] });
  });
});

describe("a unit whose door code is rotated", () => {
  /** The tenant rep rotates the code of unit 1A, and a new household registers. */
  async function rotated() {
    const w = await scene();
    await w.signInAs.tenantRep();
    expect((await rotate(w.unit.id)).status).toBe(200);
    const unit = await prisma.unit.update({ where: { id: w.unit.id }, data: { isRegistered: true } });
    return { ...w, unit, signInAsNewHousehold: () => signInAsUnit(unit) };
  }

  it.each([
    ["the next household of the unit", "newHousehold" as const],
    ["another unit", "neighbor" as const],
    ["the tenant rep", "tenantRep" as const],
  ])("leaves its entry shown to nobody: not to %s", async (_who, viewer) => {
    const w = await rotated();
    if (viewer === "newHousehold") await w.signInAsNewHousehold();
    else await w.signInAs[viewer]();

    const page = await SkillsPage();

    expect(pageText(page)).not.toContain(OWN_NOTE);
    expect(pageText(page)).toContain(NEIGHBOR_NOTE);
    if (viewer === "newHousehold") expect(elementsNamed(page, "SkillListingForm").map((form) => form.own)).toEqual([null]);
    if (viewer === "tenantRep") expect(elementsNamed(page, "RemoveSkillListing").map((button) => button.id)).toEqual([w.listings.neighbors.id]);
  });

  it("takes the last household's words out of the table at the rotation, and nobody else's", async () => {
    const w = await rotated();

    // The neighbour's entry, and the one another unit's last household left long ago, stay.
    const left = (await prisma.skillListing.findMany({ select: { unitId: true } })).map((row) => row.unitId);
    expect(left.sort()).toEqual([w.neighbor.id, w.moved.id].sort());
  });

  it("lets the next household add an entry of its own, which replaces the one left behind", async () => {
    const w = await rotated();
    await w.signInAsNewHousehold();

    expect((await save({ skills: ["tutoring"], note: "Math homework" })).status).toBe(200);

    expect(await prisma.skillListing.findMany({ where: { unitId: w.unit.id } })).toMatchObject([
      { skills: ["tutoring"], note: "Math homework", ownerSince: w.unit.qrTokenCreatedAt },
    ]);
    expect(JSON.stringify(await prisma.skillListing.findMany())).not.toContain(OWN_NOTE);
    expect(pageText(await SkillsPage())).toContain("Math homework");
  });

  it("lets the next household clear what was left behind without having an entry", async () => {
    const w = await rotated();
    await w.signInAsNewHousehold();

    expect((await deleteOwn()).status).toBe(200);

    expect(await listingOf(w.unit.id)).toBeNull();
  });
});

describe("DELETE /api/admin/skills/[id]", () => {
  it.each([
    { who: "the tenant rep", viewer: "tenantRep" as const, role: "tenant_rep", actor: (w: Scene) => w.tenantRep.id },
    { who: "a system admin who has entered the building", viewer: "systemAdminInside" as const, role: "system_admin", actor: (w: Scene) => w.systemAdmin.id },
  ])("removes an entry for $who and records it by unit, without a word of the entry", async ({ viewer, role, actor }) => {
    const w = await scene();
    await w.signInAs[viewer]();

    const response = await remove(w.listings.neighbors.id);

    expect(response.status).toBe(200);
    expect(await listingOf(w.neighbor.id)).toBeNull();
    expect(await listingOf(w.unit.id)).not.toBeNull();
    const entries = await auditEntries();
    expect(entries).toEqual([
      auditEntry({
        kind: "skill_listing_removed",
        buildingId: w.building.id,
        actorRole: role,
        actorId: actor(w),
        unitId: w.neighbor.id,
        subjectId: w.listings.neighbors.id,
        details: { unit: { unit: "2B" } },
      }),
    ]);
    expect(JSON.stringify(entries)).not.toContain(NEIGHBOR_NOTE);
    expect(JSON.stringify(entries)).not.toContain("medical");
  });

  type Refusal = { refusal: string; as: Viewer; id: (w: Scene) => string; status: number };
  const REFUSALS: Refusal[] = [
    { refusal: "a management rep", as: "mgmtRep", id: (w) => w.listings.neighbors.id, status: 403 },
    { refusal: "a unit, even for its own entry", as: "unit", id: (w) => w.listings.own.id, status: 401 },
    { refusal: "a signed-out visitor", as: "nobody", id: (w) => w.listings.own.id, status: 401 },
    { refusal: "a system admin who has entered no building", as: "systemAdminOutside", id: (w) => w.listings.own.id, status: 400 },
    { refusal: "an entry that does not exist", as: "tenantRep", id: () => "no-such-entry", status: 404 },
    { refusal: "an id with a NUL character", as: "tenantRep", id: (w) => `${w.listings.own.id}\0`, status: 404 },
    { refusal: "an entry the last household left, which nobody is shown", as: "tenantRep", id: (w) => w.listings.lastHousehold.id, status: 404 },
  ];

  it.each(REFUSALS)("refuses $refusal and changes nothing", async ({ as, id, status }) => {
    const w = await scene();
    await w.signInAs[as]();

    expect(await attempt(() => remove(id(w)))).toEqual({ status, changes: [] });
  });

  it("tells every reader of the log which unit's entry it was, and a management rep nothing", async () => {
    const w = await scene();
    await w.signInAs.tenantRep();
    await remove(w.listings.neighbors.id);

    for (const reader of ["neighbor", "unit", "tenantRep", "systemAdminInside"] as const) {
      await w.signInAs[reader]();
      const log = await readAuditLog((await getSession())!);
      expect(log?.lines.map((line) => [line.kind, line.details])).toEqual([["skill_listing_removed", { unit: { unit: "2B" } }]]);
    }
    await w.signInAs.mgmtRep();
    expect(await readAuditLog((await getSession())!)).toBeNull();
  });

  describe("when the entry in the log cannot be written", () => {
    beforeEach(refuseAuditEntries);
    afterEach(acceptAuditEntries);

    it("removes nothing", async () => {
      const w = await scene();
      await w.signInAs.tenantRep();
      const before = await everyRow();

      await expect(remove(w.listings.neighbors.id)).rejects.toThrow();

      expect(rowsChanged(before, await everyRow())).toEqual([]);
    });
  });
});
