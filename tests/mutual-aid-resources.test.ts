import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DELETE as removeResource, PUT as changeResource } from "@/app/api/admin/resources/[id]/route";
import { POST as addResource } from "@/app/api/admin/resources/route";
import ResourcesPage from "@/app/mutual-aid/resources/page";
import { appStrings } from "@/i18n/strings";
import { readAuditLog } from "@/lib/audit-log";
import { getSession } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { MUTUAL_AID_LIMITS } from "@/lib/mutual-aid-limits";
import { acceptAuditEntries, auditEntries, auditEntry, refuseAuditEntries } from "./helpers/audit-log";
import { everyRow, rowsChanged } from "./helpers/database";
import { createAdmin, createBuilding, createUnit } from "./helpers/factories";
import { createLocalResource } from "./helpers/mutual-aid";
import { elementsNamed, NOT_FOUND, pageText, redirectTo, rowsReadBy } from "./helpers/page";
import { apiRequest } from "./helpers/request";
import { signInAsAdmin, signInAsUnit, signOut } from "./helpers/session";

// Phase B11: a building's list of local resources. The tenant rep, and a system admin who
// has entered the building, keep it; the units read it; a management rep is shown none of
// it. Every change is an admin's action and is recorded, without a word of the entry.

const LAUNDROMAT = "Sunny Laundromat";
const LOCKSMITH = "Broadway Locksmith";

async function scene() {
  const building = await createBuilding();
  const unit = await createUnit(building.id, { label: "1A" });
  const tenantRep = await createAdmin("tenant_rep", building.id);
  const mgmtRep = await createAdmin("mgmt_rep", building.id);
  const systemAdmin = await createAdmin("system_admin", null);
  const laundromat = await createLocalResource(building.id, {
    name: LAUNDROMAT,
    description: "Same-day wash and fold",
    phone: "212-555-0111",
    address: "501 West 125th Street",
    url: "https://laundromat.example/",
  });
  const locksmith = await createLocalResource(building.id, { name: LOCKSMITH });
  const signInAs = {
    unit: () => signInAsUnit(unit),
    tenantRep: () => signInAsAdmin(tenantRep),
    mgmtRep: () => signInAsAdmin(mgmtRep),
    systemAdminInside: () => signInAsAdmin(systemAdmin, building.id),
    systemAdminOutside: () => signInAsAdmin(systemAdmin),
    nobody: async () => signOut(),
  };
  return { building, unit, tenantRep, mgmtRep, systemAdmin, laundromat, locksmith, signInAs };
}

type Scene = Awaited<ReturnType<typeof scene>>;
type Viewer = keyof Scene["signInAs"];

const BODEGA = { name: "Amsterdam Deli", description: "Delivers until midnight", phone: "(212) 555-0122", address: "1300 Amsterdam Avenue", url: "https://deli.example/menu" };

const add = (body: unknown) => addResource(apiRequest("/api/admin/resources", { body }));
const at = (id: string) => ({ params: Promise.resolve({ id }) });
const change = (id: string, body: unknown) => changeResource(apiRequest(`/api/admin/resources/${id}`, { method: "PUT", body }), at(id));
const remove = (id: string) => removeResource(apiRequest(`/api/admin/resources/${id}`, { method: "DELETE" }), at(id));

async function attempt(request: () => Promise<Response>) {
  const before = await everyRow();
  const response = await request();
  return { status: response.status, changes: rowsChanged(before, await everyRow()) };
}

type ListProps = { resources: { id: string; name: string; description: string; phone: string | null; address: string | null; url: string | null }[]; manage: boolean };
const lists = (page: unknown) => elementsNamed(page, "LocalResources") as ListProps[];

// THE table: who is shown the list, and who keeps it.
const READERS: { viewer: Viewer; who: string; manage: boolean }[] = [
  { viewer: "unit", who: "a unit", manage: false },
  { viewer: "tenantRep", who: "the tenant rep", manage: true },
  { viewer: "systemAdminInside", who: "a system admin who has entered the building", manage: true },
];

const KEEPERS = [
  { who: "the tenant rep", viewer: "tenantRep" as const, role: "tenant_rep", actor: (w: Scene) => w.tenantRep.id },
  { who: "a system admin who has entered the building", viewer: "systemAdminInside" as const, role: "system_admin", actor: (w: Scene) => w.systemAdmin.id },
];

describe.each(READERS)("the list of local resources, for $who", ({ viewer, manage }) => {
  it("is shown whole, in order of name, and kept only by the tenant side's admins", async () => {
    const w = await scene();
    await w.signInAs[viewer]();

    const page = await ResourcesPage();

    expect(lists(page)).toEqual([
      {
        resources: [
          { id: w.locksmith.id, name: LOCKSMITH, description: "", phone: null, address: null, url: null },
          { id: w.laundromat.id, name: LAUNDROMAT, description: "Same-day wash and fold", phone: "212-555-0111", address: "501 West 125th Street", url: "https://laundromat.example/" },
        ],
        manage,
      },
    ]);
    expect(pageText(page)).toContain(appStrings.resources_intro);
  });
});

describe("the list of local resources, for everyone else", () => {
  it("is not there for a management rep, who reads nothing of it", async () => {
    const w = await scene();
    await w.signInAs.mgmtRep();

    await expect(ResourcesPage()).rejects.toMatchObject(NOT_FOUND);
    const read = await rowsReadBy(() => ResourcesPage().catch(() => null));
    expect(read).not.toContain(LAUNDROMAT);
    expect(read).not.toContain(w.laundromat.id);
  });

  it("sends a system admin who has entered no building to the system pages", async () => {
    const w = await scene();
    await w.signInAs.systemAdminOutside();

    await expect(ResourcesPage()).rejects.toMatchObject(redirectTo("/admin/system"));
    expect(await rowsReadBy(() => ResourcesPage().catch(() => null))).not.toContain(LAUNDROMAT);
  });

  it("sends a signed-out visitor to the landing page", async () => {
    await scene();
    signOut();

    await expect(ResourcesPage()).rejects.toMatchObject(redirectTo("/"));
  });
});

describe("POST /api/admin/resources", () => {
  it.each(KEEPERS)("adds an entry to the building of $who and records that it did, without a word of the entry", async ({ viewer, role, actor }) => {
    const w = await scene();
    await w.signInAs[viewer]();

    const response = await add({ ...BODEGA, name: `  ${BODEGA.name}  ` });

    expect(response.status).toBe(201);
    const { id } = await response.json();
    expect(await prisma.localResource.findUniqueOrThrow({ where: { id } })).toMatchObject({ ...BODEGA, buildingId: w.building.id });
    const entries = await auditEntries();
    expect(entries).toEqual([auditEntry({ kind: "resource_added", buildingId: w.building.id, actorRole: role, actorId: actor(w), subjectId: id })]);
    for (const word of Object.values(BODEGA)) expect(JSON.stringify(entries)).not.toContain(word);
  });

  it("takes a name alone, and the building from the session whatever the request names", async () => {
    const w = await scene();
    const elsewhere = await createBuilding();
    await w.signInAs.tenantRep();

    const response = await add({ name: "Hardware store", buildingId: elsewhere.id });

    expect(response.status).toBe(201);
    expect(await prisma.localResource.findUniqueOrThrow({ where: { id: (await response.json()).id } })).toMatchObject({
      buildingId: w.building.id,
      name: "Hardware store",
      description: "",
      phone: null,
      address: null,
      url: null,
    });
  });

  const long = (limit: number) => "x".repeat(limit + 1);
  const INVALID: [string, Record<string, unknown> | unknown[] | null][] = [
    ["no name", { description: "A place" }],
    ["a name of spaces", { name: "   " }],
    ["a name that is not text", { name: 12 }],
    ["a name that is too long", { name: long(MUTUAL_AID_LIMITS.resourceName) }],
    ["a name with a NUL character", { name: "Deli\0" }],
    ["a description that is not text", { name: "Deli", description: ["Delivers"] }],
    ["a description that is too long", { name: "Deli", description: long(MUTUAL_AID_LIMITS.resourceDescription) }],
    ["a description with a NUL character", { name: "Deli", description: "Delivers\0" }],
    ["a phone number that is too long", { name: "Deli", phone: "2".repeat(MUTUAL_AID_LIMITS.resourcePhone + 1) }],
    ["a phone number that is words", { name: "Deli", phone: "ask for Sam at the counter" }],
    ["a phone number that is not text", { name: "Deli", phone: 2125550122 }],
    ["an address that is too long", { name: "Deli", address: long(MUTUAL_AID_LIMITS.resourceAddress) }],
    ["an address with a NUL character", { name: "Deli", address: "1300 Amsterdam\0" }],
    ["a web address without http", { name: "Deli", url: "deli.example" }],
    ["a web address that runs a script", { name: "Deli", url: "javascript:alert(document.cookie)" }],
    ["a web address that is a data: address", { name: "Deli", url: "data:text/html,<script>alert(1)</script>" }],
    ["a web address of another scheme", { name: "Deli", url: "ftp://deli.example/menu" }],
    ["a web address that carries a sign-in", { name: "Deli", url: "https://sam:secret@deli.example/" }],
    ["a web address that is too long", { name: "Deli", url: `https://deli.example/${long(MUTUAL_AID_LIMITS.resourceUrl)}` }],
    ["a web address that is not text", { name: "Deli", url: { href: "https://deli.example" } }],
    ["a body that is a list", [BODEGA]],
    ["no body at all", null],
  ];

  it.each(INVALID)("refuses %s and adds nothing", async (_case, body) => {
    const w = await scene();
    await w.signInAs.tenantRep();

    expect(await attempt(() => add(body))).toEqual({ status: 400, changes: [] });
  });

  it.each(INVALID)("refuses %s as a change, too", async (_case, body) => {
    const w = await scene();
    await w.signInAs.tenantRep();

    expect(await attempt(() => change(w.laundromat.id, body))).toEqual({ status: 400, changes: [] });
  });

  it("stores a web address as a web address: http or https, written out by the server", async () => {
    const w = await scene();
    await w.signInAs.tenantRep();

    const plain = await add({ name: "Plain", url: "  HTTP://Deli.Example/menu?day=1  " });
    const secure = await add({ name: "Secure", url: "https://deli.example" });

    const urlOf = async (response: Response) => (await prisma.localResource.findUniqueOrThrow({ where: { id: (await response.json()).id } })).url;
    expect(await urlOf(plain)).toBe("http://deli.example/menu?day=1");
    expect(await urlOf(secure)).toBe("https://deli.example/");
  });

  it("stops at the most entries a building may have", async () => {
    const w = await scene();
    await prisma.localResource.createMany({
      data: Array.from({ length: MUTUAL_AID_LIMITS.resourcesPerBuilding - 2 }, (_, n) => ({ buildingId: w.building.id, name: `Filler ${n}` })),
    });
    // Another building's entries do not count against this one's.
    await createLocalResource((await createBuilding()).id);
    await w.signInAs.tenantRep();

    expect(await attempt(() => add({ name: "One too many" }))).toEqual({ status: 409, changes: [] });
    expect(await prisma.localResource.count({ where: { buildingId: w.building.id } })).toBe(MUTUAL_AID_LIMITS.resourcesPerBuilding);
  });

  it("counts a building's own entries only: another building's full list is no obstacle", async () => {
    const w = await scene();
    const elsewhere = await createBuilding();
    await prisma.localResource.createMany({
      data: Array.from({ length: MUTUAL_AID_LIMITS.resourcesPerBuilding }, (_, n) => ({ buildingId: elsewhere.id, name: `Elsewhere ${n}` })),
    });
    await w.signInAs.tenantRep();

    expect((await add({ name: "Room for one more" })).status).toBe(201);
  });

  it("stops an admin who changes the list again and again", async () => {
    const w = await scene();
    await w.signInAs.tenantRep();

    for (let changed = 0; changed < 60; changed++) {
      expect((await change(w.locksmith.id, { name: `${LOCKSMITH} ${changed}` })).status).toBe(200);
    }
    const before = await everyRow();
    const blocked = [await add(BODEGA), await change(w.locksmith.id, { name: "One too many" }), await remove(w.locksmith.id)];

    expect(blocked.map((response) => response.status)).toEqual([429, 429, 429]);
    expect(blocked[0].headers.get("Retry-After")).toMatch(/^\d+$/);
    expect(rowsChanged(before, await everyRow())).toEqual([]);
  });
});

describe("PUT /api/admin/resources/[id]", () => {
  it.each(KEEPERS)("changes an entry for $who and records that it did", async ({ viewer, role, actor }) => {
    const w = await scene();
    await w.signInAs[viewer]();

    const response = await change(w.laundromat.id, { name: LAUNDROMAT, description: "Closed on Mondays" });

    expect(response.status).toBe(200);
    // What the request leaves out is cleared: the form sends the whole entry.
    expect(await prisma.localResource.findUniqueOrThrow({ where: { id: w.laundromat.id } })).toMatchObject({
      buildingId: w.building.id,
      name: LAUNDROMAT,
      description: "Closed on Mondays",
      phone: null,
      address: null,
      url: null,
    });
    const entries = await auditEntries();
    expect(entries).toEqual([auditEntry({ kind: "resource_changed", buildingId: w.building.id, actorRole: role, actorId: actor(w), subjectId: w.laundromat.id })]);
    expect(JSON.stringify(entries)).not.toContain("Mondays");
    expect(JSON.stringify(entries)).not.toContain(LAUNDROMAT);
  });

  it("records nothing for an entry saved as it was", async () => {
    const w = await scene();
    await w.signInAs.tenantRep();

    const { status, changes } = await attempt(() =>
      change(w.laundromat.id, { name: LAUNDROMAT, description: "Same-day wash and fold", phone: "212-555-0111", address: "501 West 125th Street", url: "https://laundromat.example/" }),
    );

    expect(status).toBe(200);
    expect(changes).toEqual([]);
  });
});

describe("DELETE /api/admin/resources/[id]", () => {
  it.each(KEEPERS)("removes an entry for $who and records that it did", async ({ viewer, role, actor }) => {
    const w = await scene();
    await w.signInAs[viewer]();

    const response = await remove(w.laundromat.id);

    expect(response.status).toBe(200);
    expect(await prisma.localResource.findMany({ select: { id: true } })).toEqual([{ id: w.locksmith.id }]);
    const entries = await auditEntries();
    expect(entries).toEqual([auditEntry({ kind: "resource_removed", buildingId: w.building.id, actorRole: role, actorId: actor(w), subjectId: w.laundromat.id })]);
    expect(JSON.stringify(entries)).not.toContain(LAUNDROMAT);
  });
});

describe("the routes that keep the list", () => {
  type Refusal = { who: string; as: Viewer; status: number };
  const REFUSED: Refusal[] = [
    { who: "a unit", as: "unit", status: 401 },
    { who: "a signed-out visitor", as: "nobody", status: 401 },
    { who: "a management rep", as: "mgmtRep", status: 403 },
    { who: "a system admin who has entered no building", as: "systemAdminOutside", status: 400 },
  ];

  it.each(REFUSED)("add, change and remove nothing for $who", async ({ as, status }) => {
    const w = await scene();
    await w.signInAs[as]();

    expect(await attempt(() => add(BODEGA))).toEqual({ status, changes: [] });
    expect(await attempt(() => change(w.laundromat.id, BODEGA))).toEqual({ status, changes: [] });
    expect(await attempt(() => remove(w.laundromat.id))).toEqual({ status, changes: [] });
  });

  it.each([
    ["an entry that does not exist", "no-such-entry"],
    ["an id with a NUL character", "entry\0"],
  ])("do not find %s", async (_case, id) => {
    const w = await scene();
    await w.signInAs.tenantRep();

    expect(await attempt(() => change(id, BODEGA))).toEqual({ status: 404, changes: [] });
    expect(await attempt(() => remove(id))).toEqual({ status: 404, changes: [] });
  });

  it("tell every reader of the log that the list changed, and a management rep nothing", async () => {
    const w = await scene();
    await w.signInAs.tenantRep();
    await add(BODEGA);
    await change(w.laundromat.id, { name: "Sunny Wash" });
    await remove(w.locksmith.id);

    for (const reader of ["unit", "tenantRep", "systemAdminInside"] as const) {
      await w.signInAs[reader]();
      const log = await readAuditLog((await getSession())!);
      // In whatever order: entries written within one millisecond have no order of their own.
      expect(log?.lines.map((line) => [line.kind, line.details]).sort()).toEqual([
        ["resource_added", {}],
        ["resource_changed", {}],
        ["resource_removed", {}],
      ]);
    }
    await w.signInAs.mgmtRep();
    expect(await readAuditLog((await getSession())!)).toBeNull();
  });

  describe("when the entry in the log cannot be written", () => {
    beforeEach(refuseAuditEntries);
    afterEach(acceptAuditEntries);

    it("add, change and remove nothing", async () => {
      const w = await scene();
      await w.signInAs.tenantRep();
      const before = await everyRow();

      await expect(add(BODEGA)).rejects.toThrow();
      await expect(change(w.laundromat.id, BODEGA)).rejects.toThrow();
      await expect(remove(w.laundromat.id)).rejects.toThrow();

      expect(rowsChanged(before, await everyRow())).toEqual([]);
    });
  });
});
