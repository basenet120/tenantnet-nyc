import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as rotateQrCode } from "@/app/api/admin/units/[id]/rotate/route";
import { POST as confirmUpload } from "@/app/api/vault/[id]/complete/route";
import { DELETE as deleteDocument, GET as download, PATCH as changeAudience } from "@/app/api/vault/[id]/route";
import { POST as authorizeUpload } from "@/app/api/vault/uploads/route";
import VaultPage from "@/app/vault/page";
import { appStrings } from "@/i18n/strings";
import { auditWording, readAuditLog } from "@/lib/audit-log";
import { getSession } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { clearAbandonedDocuments, removeDocuments } from "@/lib/vault";
import { VAULT_LIMITS, VAULT_TYPES } from "@/lib/vault-limits";
import { acceptAuditEntries, auditEntries, auditEntry, refuseAuditEntries } from "./helpers/audit-log";
import { everyRow, rowsChanged } from "./helpers/database";
import { createAdmin, createBuilding, createUnit } from "./helpers/factories";
import { elementsNamed, pageText, redirectTo, rowsReadBy } from "./helpers/page";
import { apiRequest } from "./helpers/request";
import { signInAsAdmin, signInAsUnit } from "./helpers/session";
import { FILE_BYTES, VAULT_TOKEN, createVaultDocument, fakeVaultStore, vaultRows, type FakeVaultStore } from "./helpers/vault";

// Nothing is sent to Vercel Blob: the client is replaced, and answers from `store`.
const blob = vi.hoisted(() => {
  class BlobNotFoundError extends Error {}
  return { get: vi.fn(), head: vi.fn(), del: vi.fn(), clientToken: vi.fn(), BlobNotFoundError };
});
vi.mock("@vercel/blob", () => ({ get: blob.get, head: blob.head, del: blob.del, BlobNotFoundError: blob.BlobNotFoundError }));
vi.mock("@vercel/blob/client", () => ({ generateClientTokenFromReadWriteToken: blob.clientToken }));

let store: FakeVaultStore;

beforeEach(() => {
  vi.stubEnv("VAULT_READ_WRITE_TOKEN", VAULT_TOKEN);
  store = fakeVaultStore(blob);
});

const MB = 1024 * 1024;
const DAY = 24 * 60 * 60 * 1000;

const at = (id: string) => ({ params: Promise.resolve({ id }) });
const fetchFile = (id: string) => download(apiRequest(`/api/vault/${id}`), at(id));
const remove = (id: string) => deleteDocument(apiRequest(`/api/vault/${id}`, { method: "DELETE" }), at(id));
const setAudience = (id: string, audience: unknown) =>
  changeAudience(apiRequest(`/api/vault/${id}`, { method: "PATCH", body: { audience } }), at(id));
const confirm = (id: string) => confirmUpload(apiRequest(`/api/vault/${id}/complete`, { method: "POST" }), at(id));
const authorize = (body: unknown) => authorizeUpload(apiRequest("/api/vault/uploads", { body }));

const PDF = { title: "Lease 2026", contentType: "application/pdf", size: 120_000 };

/** One building with every kind of document in its vault, and everyone who might ask for one. */
async function scene() {
  const building = await createBuilding();
  const unit = await createUnit(building.id);
  const neighbor = await createUnit(building.id);
  const tenantRep = await createAdmin("tenant_rep", building.id);
  const mgmtRep = await createAdmin("mgmt_rep", building.id);
  const systemAdmin = await createAdmin("system_admin", null);
  const forThe = (audience: "reps" | "tenants" | "everyone") => ({ buildingId: building.id, audience });
  const lastHousehold = { ...unit, qrTokenCreatedAt: new Date(unit.qrTokenCreatedAt.getTime() - 30 * DAY) };
  const docs = {
    own: await createVaultDocument(store, { unit }, { title: "Own lease" }),
    neighbors: await createVaultDocument(store, { unit: neighbor }, { title: "Neighbor rent history" }),
    reps: await createVaultDocument(store, forThe("reps"), { title: "Reps legal strategy" }),
    tenants: await createVaultDocument(store, forThe("tenants"), { title: "Tenants meeting minutes" }),
    everyone: await createVaultDocument(store, forThe("everyone"), { title: "Everyone house rules" }),
    // Nobody's: an upload that was never confirmed, a deleted document whose file is still
    // in the store, and what the unit's last household left behind.
    ownPending: await createVaultDocument(store, { unit }, { title: "Own unconfirmed upload", storedAt: null }),
    ownRemoved: await createVaultDocument(store, { unit }, { title: "Own deleted file", removedAt: new Date() }),
    ownBefore: await createVaultDocument(store, { unit: lastHousehold }, { title: "Last household lease" }),
    buildingPending: await createVaultDocument(store, forThe("everyone"), { title: "Building unconfirmed upload", storedAt: null }),
    buildingRemoved: await createVaultDocument(store, forThe("everyone"), { title: "Building deleted file", removedAt: new Date() }),
  };
  const signInAs = {
    unit: () => signInAsUnit(unit),
    neighbor: () => signInAsUnit(neighbor),
    tenantRep: () => signInAsAdmin(tenantRep),
    mgmtRep: () => signInAsAdmin(mgmtRep),
    systemAdminInside: () => signInAsAdmin(systemAdmin, building.id),
    systemAdminOutside: () => signInAsAdmin(systemAdmin),
  };
  return { building, unit, neighbor, tenantRep, mgmtRep, systemAdmin, docs, signInAs };
}

type Scene = Awaited<ReturnType<typeof scene>>;
type DocKey = keyof Scene["docs"];
type Viewer = keyof Scene["signInAs"];

const DOC_KEYS: DocKey[] = ["own", "neighbors", "reps", "tenants", "everyone", "ownPending", "ownRemoved", "ownBefore", "buildingPending", "buildingRemoved"];

// THE table: who may see which document. Everything a viewer is not listed for is hidden
// from it, in the list, in what the page reads, and at the document's own address.
const VIEWERS: { viewer: Viewer; who: string; sees: DocKey[] }[] = [
  { viewer: "unit", who: "the unit that stored a document", sees: ["own", "tenants", "everyone"] },
  { viewer: "neighbor", who: "another unit of the building", sees: ["neighbors", "tenants", "everyone"] },
  { viewer: "tenantRep", who: "the tenant rep", sees: ["reps", "tenants", "everyone"] },
  { viewer: "mgmtRep", who: "a management rep", sees: ["everyone"] },
  { viewer: "systemAdminInside", who: "a system admin who has entered the building", sees: ["reps", "tenants", "everyone"] },
  { viewer: "systemAdminOutside", who: "a system admin who has entered no building", sees: [] },
];

type PanelProps = {
  kind: "unit" | "building";
  documents: { id: string; title: string; audience: string | null }[];
  manage: boolean;
  configured: boolean;
  usage: { usedBytes: number; quotaBytes: number } | null;
};

const panels = (page: unknown) => elementsNamed(page, "VaultDocuments") as PanelProps[];

describe("The limits of the vault", () => {
  it("are 50 MB a file, 500 MB a unit and 2 GB of building documents", () => {
    expect(VAULT_LIMITS).toMatchObject({
      maxFileBytes: 50 * MB,
      unitQuotaBytes: 500 * MB,
      unitMaxDocuments: 200,
      buildingQuotaBytes: 2048 * MB,
      buildingMaxDocuments: 500,
      titleMax: 200,
      uploadMinutes: 15,
      abandonedAfterHours: 24,
    });
  });

  it("take documents and photos, and nothing a browser would run", () => {
    expect(Object.keys(VAULT_TYPES).sort()).toEqual(
      [
        "application/msword",
        "application/pdf",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "image/heic",
        "image/heif",
        "image/jpeg",
        "image/png",
        "image/webp",
        "text/plain",
      ].sort(),
    );
  });
});

describe.each(VIEWERS)("A document in the vault, for $who", ({ viewer, sees }) => {
  it("is given to exactly those who may see it", async () => {
    const s = await scene();
    await s.signInAs[viewer]();

    for (const key of DOC_KEYS) {
      const response = await fetchFile(s.docs[key].id);
      expect([key, response.status]).toEqual([key, sees.includes(key) ? 200 : 404]);
      // A refusal says the same for a hidden document as for one that never existed.
      if (!sees.includes(key)) expect(await response.json()).toEqual({ error: "Document not found" });
    }

    // The store was asked for those files and for no other.
    expect(blob.get.mock.calls.map(([pathname]) => pathname).sort()).toEqual(sees.map((key) => s.docs[key].pathname).sort());
  });

  it("is listed on the vault page for exactly those, and the page reads no other", async () => {
    const s = await scene();
    await s.signInAs[viewer]();

    if (viewer === "systemAdminOutside") {
      await expect(VaultPage()).rejects.toMatchObject(redirectTo("/admin/system"));
      return;
    }

    const page = await VaultPage();
    const listed = panels(page).flatMap((panel) => panel.documents.map((document) => document.title));
    expect(listed.sort()).toEqual(sees.map((key) => s.docs[key].title).sort());

    const text = pageText(page);
    const read = await rowsReadBy(() => VaultPage());
    for (const key of DOC_KEYS) {
      // Where a file is kept is the server's business: it is never sent to a browser.
      expect(text).not.toContain(s.docs[key].pathname);
      if (sees.includes(key)) continue;
      expect([key, text.includes(s.docs[key].title), text.includes(s.docs[key].id)]).toEqual([key, false, false]);
      expect([key, read.includes(s.docs[key].title), read.includes(s.docs[key].id)]).toEqual([key, false, false]);
    }
  });
});

describe("The vault, for a visitor who is not signed in", () => {
  it("is closed: no page, no file, no upload, no change", async () => {
    const s = await scene();
    const before = await everyRow();

    await expect(VaultPage()).rejects.toMatchObject(redirectTo("/"));
    for (const key of DOC_KEYS) {
      expect((await fetchFile(s.docs[key].id)).status).toBe(401);
      expect((await remove(s.docs[key].id)).status).toBe(401);
      expect((await setAudience(s.docs[key].id, "everyone")).status).toBe(401);
      expect((await confirm(s.docs[key].id)).status).toBe(401);
    }
    expect((await authorize(PDF)).status).toBe(401);

    expect(rowsChanged(before, await everyRow())).toEqual([]);
    for (const call of [blob.get, blob.head, blob.del, blob.clientToken]) expect(call).not.toHaveBeenCalled();
  });
});

describe("The vault page", () => {
  it("shows a unit its own documents with how much room is left, and the building's without", async () => {
    const s = await scene();
    await s.signInAs.unit();

    const [own, building] = panels(await VaultPage());

    expect(own).toMatchObject({ kind: "unit", manage: true, configured: true });
    // Its stored document and its unconfirmed upload: both hold room until they are gone.
    expect(own.usage).toEqual({ usedBytes: 2000, quotaBytes: VAULT_LIMITS.unitQuotaBytes });
    // How much the building keeps would count documents the unit is not shown.
    expect(building).toMatchObject({ kind: "building", manage: false, usage: null });
  });

  it.each(["tenantRep", "systemAdminInside"] as const)("lets %s manage the building's documents, and shows no unit's", async (viewer) => {
    const s = await scene();
    await s.signInAs[viewer]();

    const shown = panels(await VaultPage());

    expect(shown).toHaveLength(1);
    expect(shown[0]).toMatchObject({ kind: "building", manage: true, configured: true });
    // Three stored and one unconfirmed. Nothing of any unit's is counted.
    expect(shown[0].usage).toEqual({ usedBytes: 4000, quotaBytes: VAULT_LIMITS.buildingQuotaBytes });
    expect(shown[0].documents.map((document) => document.audience).sort()).toEqual(["everyone", "reps", "tenants"]);
  });

  it("gives a management rep a list to read, with no count of anything else", async () => {
    const s = await scene();
    await s.signInAs.mgmtRep();

    const shown = panels(await VaultPage());

    expect(shown).toHaveLength(1);
    expect(shown[0]).toMatchObject({ kind: "building", manage: false, usage: null });
    expect(shown[0].documents).toHaveLength(1);
  });

  it("gives a management rep with nothing shared the same empty list as an empty vault", async () => {
    const s = await scene();
    await prisma.vaultDocument.updateMany({ where: { id: s.docs.everyone.id }, data: { audience: "tenants" } });
    await s.signInAs.mgmtRep();
    const withHidden = pageText(await VaultPage());

    await prisma.vaultDocument.deleteMany();
    const withNone = pageText(await VaultPage());

    expect(withHidden).toBe(withNone);
  });
});

describe("POST /api/vault/uploads", () => {
  it("lets a unit start an upload into its own vault, to one address, for one file", async () => {
    const building = await createBuilding();
    const unit = await createUnit(building.id);
    await signInAsUnit(unit);

    const response = await authorize(PDF);

    expect(response.status).toBe(201);
    const [row] = await vaultRows();
    expect(row).toMatchObject({
      buildingId: building.id,
      unitId: unit.id,
      ownerSince: unit.qrTokenCreatedAt,
      audience: null,
      title: "Lease 2026",
      contentType: "application/pdf",
      sizeBytes: 120_000,
      pathname: `vault/${building.id}/${unit.id}/${row.id}.pdf`,
      // Not a document yet: nobody is shown it until the server has seen the file.
      storedAt: null,
      removedAt: null,
    });

    // What the browser may do with the token: put that one file there, once, soon.
    expect(blob.clientToken).toHaveBeenCalledTimes(1);
    const [options] = blob.clientToken.mock.calls[0];
    expect(options).toEqual({
      token: VAULT_TOKEN,
      pathname: row.pathname,
      maximumSizeInBytes: 120_000,
      allowedContentTypes: ["application/pdf"],
      validUntil: expect.any(Number),
      addRandomSuffix: false,
      allowOverwrite: false,
      cacheControlMaxAge: 60,
    });
    const minutes = (options.validUntil - Date.now()) / 60_000;
    expect(minutes).toBeGreaterThan(14);
    expect(minutes).toBeLessThanOrEqual(15);

    // The answer carries that token, never the store's own.
    const answer = await response.json();
    expect(answer).toEqual({ id: row.id, pathname: row.pathname, clientToken: `vercel_blob_client_for:${row.pathname}` });
    expect(JSON.stringify(answer)).not.toContain(VAULT_TOKEN);
  });

  it("takes the building and the owner from the session, never from the request", async () => {
    const s = await scene();
    const elsewhere = await createBuilding();
    await s.signInAs.unit();

    const response = await authorize({ ...PDF, buildingId: elsewhere.id, unitId: s.neighbor.id, audience: "everyone", ownerSince: null });

    expect(response.status).toBe(201);
    const row = await prisma.vaultDocument.findUniqueOrThrow({ where: { id: (await response.json()).id } });
    // A unit adds to its own vault and to nothing else: not a neighbor's, not the building's.
    expect(row).toMatchObject({ buildingId: s.building.id, unitId: s.unit.id, audience: null });

    // An audience is not a unit's to give, so what it sends for one is not even read.
    expect((await authorize({ ...PDF, audience: "the whole city" })).status).toBe(201);
    expect((await vaultRows()).filter((document) => document.unitId === s.unit.id).every((document) => document.audience === null)).toBe(true);
  });

  it("does not let the name of a file choose where it is stored", async () => {
    const building = await createBuilding();
    await signInAsUnit(await createUnit(building.id));

    const response = await authorize({ ...PDF, title: "../../uploads/Lease <2026>.pdf" });

    expect(response.status).toBe(201);
    const { pathname } = await response.json();
    expect(pathname).toMatch(/^vault\/[0-9a-f-]{36}\/[0-9a-f-]{36}\/[0-9a-f-]{36}\.pdf$/);
  });

  it.each(["tenantRep", "systemAdminInside"] as const)("lets %s add a document of the building, for the tenant rep only unless it says otherwise", async (viewer) => {
    const s = await scene();
    await prisma.vaultDocument.deleteMany();
    await s.signInAs[viewer]();

    expect((await authorize(PDF)).status).toBe(201);
    expect((await authorize({ ...PDF, audience: "tenants" })).status).toBe(201);
    expect((await authorize({ ...PDF, audience: "everyone", unitId: s.unit.id })).status).toBe(201);

    const rows = await vaultRows();
    // The most private audience is the one nobody had to choose. And an admin has no way
    // to put a file in a unit's vault.
    expect(rows.map((row) => [row.buildingId, row.unitId, row.ownerSince, row.audience])).toEqual([
      [s.building.id, null, null, "reps"],
      [s.building.id, null, null, "tenants"],
      [s.building.id, null, null, "everyone"],
    ]);
    expect(rows[0].pathname).toBe(`vault/${s.building.id}/building/${rows[0].id}.pdf`);
  });

  it("refuses an audience that does not exist", async () => {
    const s = await scene();
    await s.signInAs.tenantRep();
    const before = await everyRow();

    for (const audience of ["public", "unit", "", 7, null, ["everyone"]]) {
      expect([audience, (await authorize({ ...PDF, audience })).status]).toEqual([audience, 400]);
    }

    expect(rowsChanged(before, await everyRow())).toEqual([]);
    expect(blob.clientToken).not.toHaveBeenCalled();
  });

  it("refuses a management rep, who stores nothing here", async () => {
    const s = await scene();
    await s.signInAs.mgmtRep();
    const before = await everyRow();

    const response = await authorize({ ...PDF, audience: "everyone" });

    expect(response.status).toBe(403);
    expect(rowsChanged(before, await everyRow())).toEqual([]);
    expect(blob.clientToken).not.toHaveBeenCalled();
  });

  it("refuses a system admin who has entered no building: there is no vault to add to", async () => {
    const s = await scene();
    await s.signInAs.systemAdminOutside();
    const before = await everyRow();

    const response = await authorize(PDF);

    expect(response.status).toBe(400);
    expect(rowsChanged(before, await everyRow())).toEqual([]);
    expect(blob.clientToken).not.toHaveBeenCalled();
  });

  it.each([
    ["no title", { ...PDF, title: undefined }],
    ["a title of spaces", { ...PDF, title: "   " }],
    ["a title that is not text", { ...PDF, title: 7 }],
    ["a title of 201 characters", { ...PDF, title: "x".repeat(201) }],
    ["a title with a NUL character", { ...PDF, title: "lease\u0000" }],
    ["no size", { ...PDF, size: undefined }],
    ["a size that is text", { ...PDF, size: "120000" }],
    ["a size of zero", { ...PDF, size: 0 }],
    ["a negative size", { ...PDF, size: -1 }],
    ["a size that is not a whole number", { ...PDF, size: 10.5 }],
    ["a file one byte over 50 MB", { ...PDF, size: 50 * MB + 1 }],
    ["no type", { ...PDF, contentType: undefined }],
    ["a web page", { ...PDF, contentType: "text/html" }],
    ["an SVG image", { ...PDF, contentType: "image/svg+xml" }],
    // Names every object has, which a lookup with `in` would take for a type on the list.
    ["a type that is the name of something every object has", { ...PDF, contentType: "constructor" }],
    ["a type that is toString", { ...PDF, contentType: "toString" }],
    ["a type in capitals that is not on the list as written", { ...PDF, contentType: "APPLICATION/PDF" }],
    ["a list of types", { ...PDF, contentType: ["application/pdf"] }],
    ["a body that is a list", [PDF]],
    ["a body that is text", "application/pdf"],
  ])("refuses %s", async (_what, body) => {
    await signInAsUnit(await createUnit((await createBuilding()).id));

    const response = await authorize(body);

    expect(response.status).toBe(400);
    expect(await vaultRows()).toEqual([]);
    expect(blob.clientToken).not.toHaveBeenCalled();
  });

  it("refuses a body that is not JSON", async () => {
    await signInAsUnit(await createUnit((await createBuilding()).id));

    const response = await authorizeUpload(new NextRequest("http://localhost:3000/api/vault/uploads", { method: "POST", body: "{not json" }));

    expect(response.status).toBe(400);
    expect(await vaultRows()).toEqual([]);
  });

  it("takes a file of exactly 50 MB, and a title of exactly 200 characters with the spaces around it gone", async () => {
    await signInAsUnit(await createUnit((await createBuilding()).id));

    const response = await authorize({ ...PDF, size: 50 * MB, title: `  ${"x".repeat(200)}  ` });

    expect(response.status).toBe(201);
    expect((await vaultRows())[0]).toMatchObject({ sizeBytes: 50 * MB, title: "x".repeat(200) });
  });

  it.each(Object.entries(VAULT_TYPES))("stores %s under .%s", async (contentType, extension) => {
    await signInAsUnit(await createUnit((await createBuilding()).id));

    const response = await authorize({ ...PDF, contentType });

    expect(response.status).toBe(201);
    expect((await response.json()).pathname).toMatch(new RegExp(`\\.${extension}$`));
    expect(blob.clientToken.mock.calls[0][0].allowedContentTypes).toEqual([contentType]);
  });

  it("takes 30 from one account in an hour, then asks it to wait", async () => {
    const building = await createBuilding();
    await signInAsUnit(await createUnit(building.id));
    for (let n = 0; n < 30; n++) expect((await authorize({ ...PDF, size: 1 })).status).toBe(201);

    const blocked = await authorize({ ...PDF, size: 1 });

    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("Retry-After"))).toBeGreaterThan(0);
    expect(await vaultRows()).toHaveLength(30);

    // The limit follows the account: the next unit is not held up.
    await signInAsUnit(await createUnit(building.id));
    expect((await authorize(PDF)).status).toBe(201);
  });
});

describe("The room in the vault", () => {
  it("is 500 MB for a unit, counting what it has stored and what it has started", async () => {
    const s = await scene();
    await prisma.vaultDocument.deleteMany();
    for (let n = 0; n < 9; n++) await createVaultDocument(store, { unit: s.unit }, { sizeBytes: 50 * MB });
    await createVaultDocument(store, { unit: s.unit }, { sizeBytes: 50 * MB - 10, storedAt: null });
    await s.signInAs.unit();

    expect((await authorize({ ...PDF, size: 11 })).status).toBe(413);
    expect(await vaultRows()).toHaveLength(10);
    expect(blob.clientToken).not.toHaveBeenCalled();

    expect((await authorize({ ...PDF, size: 10 })).status).toBe(201);
    expect((await authorize({ ...PDF, size: 1 })).status).toBe(413);
  });

  it("is each unit's own: a full neighbor, a full building and deleted files take none of it", async () => {
    const s = await scene();
    await prisma.vaultDocument.deleteMany();
    const full = { sizeBytes: 50 * MB };
    for (let n = 0; n < 10; n++) await createVaultDocument(store, { unit: s.neighbor }, full);
    for (let n = 0; n < 10; n++) await createVaultDocument(store, { unit: s.unit }, { ...full, removedAt: new Date() });
    // What the household before this one left is not this one's either.
    const lastHousehold = { ...s.unit, qrTokenCreatedAt: new Date(s.unit.qrTokenCreatedAt.getTime() - 30 * DAY) };
    for (let n = 0; n < 10; n++) await createVaultDocument(store, { unit: lastHousehold }, full);
    for (let n = 0; n < 41; n++) await createVaultDocument(store, { buildingId: s.building.id, audience: "tenants" }, full);

    await s.signInAs.unit();
    expect((await authorize({ ...PDF, size: 50 * MB })).status).toBe(201);

    await s.signInAs.neighbor();
    expect((await authorize({ ...PDF, size: 1 })).status).toBe(413);
  });

  it("is 2 GB for the building's documents, whatever the units keep", async () => {
    const s = await scene();
    await prisma.vaultDocument.deleteMany();
    for (let n = 0; n < 10; n++) await createVaultDocument(store, { unit: s.unit }, { sizeBytes: 50 * MB });
    for (let n = 0; n < 40; n++) await createVaultDocument(store, { buildingId: s.building.id, audience: "reps" }, { sizeBytes: 50 * MB });
    await s.signInAs.tenantRep();

    // 40 files of 50 MB leave 48 MB of the 2048.
    expect((await authorize({ ...PDF, size: 48 * MB + 1 })).status).toBe(413);
    expect((await authorize({ ...PDF, size: 48 * MB })).status).toBe(201);
  });

  it("holds 200 documents for a unit and 500 for the building, however small", async () => {
    const s = await scene();
    await prisma.vaultDocument.deleteMany();
    const row = (n: number, owner: object) => ({ ...owner, buildingId: s.building.id, title: `Small ${n}`, contentType: "text/plain", sizeBytes: 1, pathname: `vault/small/${n}.txt`, storedAt: new Date() });
    await prisma.vaultDocument.createMany({
      data: [
        ...Array.from({ length: 199 }, (_, n) => row(n, { unitId: s.unit.id, ownerSince: s.unit.qrTokenCreatedAt })),
        ...Array.from({ length: 499 }, (_, n) => row(1000 + n, { audience: "tenants" as const })),
      ],
    });

    await s.signInAs.unit();
    expect((await authorize({ ...PDF, size: 1 })).status).toBe(201);
    expect((await authorize({ ...PDF, size: 1 })).status).toBe(413);

    await s.signInAs.tenantRep();
    expect((await authorize({ ...PDF, size: 1 })).status).toBe(201);
    expect((await authorize({ ...PDF, size: 1 })).status).toBe(413);
  });
});

describe("POST /api/vault/[id]/complete", () => {
  it("makes the upload a document once the file is in the store, at the size the store holds", async () => {
    const s = await scene();
    await s.signInAs.unit();
    store.set(s.docs.ownPending.pathname, { size: 640, contentType: "application/pdf" });
    expect((await fetchFile(s.docs.ownPending.id)).status).toBe(404);

    const response = await confirm(s.docs.ownPending.id);

    expect(response.status).toBe(200);
    expect(blob.head).toHaveBeenCalledWith(s.docs.ownPending.pathname, { token: VAULT_TOKEN });
    const row = await prisma.vaultDocument.findUniqueOrThrow({ where: { id: s.docs.ownPending.id } });
    expect(row.storedAt).toBeInstanceOf(Date);
    expect(row.sizeBytes).toBe(640);
    expect((await fetchFile(s.docs.ownPending.id)).status).toBe(200);
  });

  it("leaves it hidden while the file has not arrived", async () => {
    const s = await scene();
    await s.signInAs.unit();
    store.delete(s.docs.ownPending.pathname);
    const before = await everyRow();

    const response = await confirm(s.docs.ownPending.id);

    expect(response.status).toBe(409);
    expect(rowsChanged(before, await everyRow())).toEqual([]);
    expect((await fetchFile(s.docs.ownPending.id)).status).toBe(404);
  });

  it("leaves it hidden, and says so, when the store cannot be asked", async () => {
    const s = await scene();
    await s.signInAs.unit();
    blob.head.mockRejectedValueOnce(new Error(`Failed to reach the store with ${VAULT_TOKEN}`));
    const before = await everyRow();

    const response = await confirm(s.docs.ownPending.id);

    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ error: "The upload could not be confirmed. Please try again." });
    expect(rowsChanged(before, await everyRow())).toEqual([]);
  });

  it("removes a file larger than the upload was authorized for, and the upload with it", async () => {
    const s = await scene();
    await s.signInAs.unit();
    store.set(s.docs.ownPending.pathname, { size: s.docs.ownPending.sizeBytes + 1, contentType: "application/pdf" });

    const response = await confirm(s.docs.ownPending.id);

    expect(response.status).toBe(413);
    expect(store.has(s.docs.ownPending.pathname)).toBe(false);
    expect(await prisma.vaultDocument.findUnique({ where: { id: s.docs.ownPending.id } })).toBeNull();
  });

  it("answers the same for a document that is already stored, without asking the store again", async () => {
    const s = await scene();
    await s.signInAs.unit();
    const before = await everyRow();

    const response = await confirm(s.docs.own.id);

    expect(response.status).toBe(200);
    expect(blob.head).not.toHaveBeenCalled();
    expect(rowsChanged(before, await everyRow())).toEqual([]);
  });

  it("lets the tenant rep confirm an upload of the building's", async () => {
    const s = await scene();
    await s.signInAs.tenantRep();

    expect((await confirm(s.docs.buildingPending.id)).status).toBe(200);

    // It was for everyone, so the management rep reads it from now on, and not before.
    await s.signInAs.mgmtRep();
    expect((await fetchFile(s.docs.buildingPending.id)).status).toBe(200);
  });

  it.each([
    ["a unit, of a neighbor's upload", "unit", "neighborsPending", 404],
    ["a unit, of the building's upload", "unit", "buildingPending", 404],
    ["a unit, of what its last household started", "unit", "beforePending", 404],
    ["a unit, of an upload it has deleted", "unit", "ownRemoved", 404],
    ["the tenant rep, of a unit's upload", "tenantRep", "ownPending", 404],
    ["a system admin inside, of a unit's upload", "systemAdminInside", "ownPending", 404],
    ["a system admin outside, of the building's upload", "systemAdminOutside", "buildingPending", 400],
    ["a management rep, of the building's upload", "mgmtRep", "buildingPending", 403],
  ] as const)("is refused to %s", async (_who, viewer, key, status) => {
    const s = await scene();
    const lastHousehold = { ...s.unit, qrTokenCreatedAt: new Date(s.unit.qrTokenCreatedAt.getTime() - 30 * DAY) };
    const docs = {
      ...s.docs,
      neighborsPending: await createVaultDocument(store, { unit: s.neighbor }, { storedAt: null }),
      beforePending: await createVaultDocument(store, { unit: lastHousehold }, { storedAt: null }),
    };
    await s.signInAs[viewer]();
    const before = await everyRow();

    const response = await confirm(docs[key].id);

    expect(response.status).toBe(status);
    expect(rowsChanged(before, await everyRow())).toEqual([]);
    expect(blob.head).not.toHaveBeenCalled();
  });

  it("takes 60 from one account in an hour, then asks it to wait", async () => {
    const s = await scene();
    await s.signInAs.unit();
    for (let n = 0; n < 60; n++) expect((await confirm(s.docs.own.id)).status).toBe(200);

    const blocked = await confirm(s.docs.own.id);

    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("Retry-After"))).toBeGreaterThan(0);
  });
});

describe("GET /api/vault/[id]", () => {
  it("sends the file as a download that no browser renders, caches or guesses the type of", async () => {
    const s = await scene();
    await s.signInAs.unit();

    // Whatever type the store has for the file, the one sent is the one on record.
    store.set(s.docs.own.pathname, { size: 1000, contentType: "text/html" });

    const response = await fetchFile(s.docs.own.id);

    expect(response.status).toBe(200);
    expect(await response.text()).toBe(FILE_BYTES);
    expect(response.headers.get("content-length")).toBe(String(FILE_BYTES.length));
    expect(blob.get).toHaveBeenCalledWith(s.docs.own.pathname, { access: "private", token: VAULT_TOKEN });
    expect(Object.fromEntries(response.headers)).toMatchObject({
      "content-type": "application/pdf",
      "content-disposition": `attachment; filename="document.pdf"; filename*=UTF-8''Own%20lease.pdf`,
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; sandbox",
    });
  });

  it("answers with the file and no address: nothing in the response leads to the store", async () => {
    const s = await scene();
    await s.signInAs.unit();

    const response = await fetchFile(s.docs.own.id);

    const headers = JSON.stringify(Object.fromEntries(response.headers));
    expect(response.redirected).toBe(false);
    expect(response.headers.get("location")).toBeNull();
    for (const secret of ["blob.vercel-storage.com", "VaultStore456", s.docs.own.pathname, VAULT_TOKEN]) expect(headers).not.toContain(secret);
  });

  it("names the download after the title without letting the title write a header", async () => {
    const building = await createBuilding();
    const unit = await createUnit(building.id);
    const title = `Contrato "2026" / año (firmado)\r\nSet-Cookie: x=1`;
    const document = await createVaultDocument(store, { unit }, { title, contentType: "image/jpeg" });
    await signInAsUnit(unit);

    const response = await fetchFile(document.id);

    expect(response.status).toBe(200);
    expect(response.headers.get("set-cookie")).toBeNull();
    const disposition = response.headers.get("content-disposition")!;
    expect(disposition).toMatch(/^attachment; filename="document\.jpg"; filename\*=UTF-8''[A-Za-z0-9%._~-]+$/);
    const name = decodeURIComponent(disposition.split("''")[1]);
    expect(name).toBe(`Contrato "2026" - año (firmado)--Set-Cookie: x=1.jpg`);
  });

  it("says a document is not there when its file is gone from the store", async () => {
    const s = await scene();
    await s.signInAs.unit();
    store.delete(s.docs.own.pathname);

    const response = await fetchFile(s.docs.own.id);

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "Document not found" });
  });

  it("says so, and no more, when the store cannot be read", async () => {
    const s = await scene();
    await s.signInAs.unit();
    blob.get.mockRejectedValueOnce(new Error(`Failed to fetch ${s.docs.own.pathname} with ${VAULT_TOKEN}`));

    const response = await fetchFile(s.docs.own.id);

    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ error: "The document could not be read. Please try again." });
  });

  it("gives one account 120 files an hour, then asks it to wait", async () => {
    const s = await scene();
    await s.signInAs.unit();
    for (let n = 0; n < 120; n++) expect((await fetchFile(s.docs.own.id)).status).toBe(200);

    const blocked = await fetchFile(s.docs.own.id);

    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("Retry-After"))).toBeGreaterThan(0);
    expect(blob.get).toHaveBeenCalledTimes(120);

    await s.signInAs.neighbor();
    expect((await fetchFile(s.docs.tenants.id)).status).toBe(200);
  });
});

describe("DELETE /api/vault/[id]", () => {
  it("lets a unit delete its own document: the file leaves the store, then the row goes", async () => {
    const s = await scene();
    await s.signInAs.unit();

    const response = await remove(s.docs.own.id);

    expect(response.status).toBe(200);
    expect(blob.del).toHaveBeenCalledWith(s.docs.own.pathname, { token: VAULT_TOKEN });
    expect(store.has(s.docs.own.pathname)).toBe(false);
    expect(await prisma.vaultDocument.findUnique({ where: { id: s.docs.own.id } })).toBeNull();
    // What a unit does with its own documents is no admin's action.
    expect(await auditEntries()).toEqual([]);
  });

  it("lets a unit drop an upload it started", async () => {
    const s = await scene();
    await s.signInAs.unit();

    expect((await remove(s.docs.ownPending.id)).status).toBe(200);

    expect(store.has(s.docs.ownPending.pathname)).toBe(false);
    expect(await prisma.vaultDocument.findUnique({ where: { id: s.docs.ownPending.id } })).toBeNull();
  });

  it.each([
    ["a unit, for a neighbor's document", "unit", "neighbors", 404],
    ["a unit, for a document of the building it can read", "unit", "tenants", 404],
    ["a unit, for a document of the building it cannot read", "unit", "reps", 404],
    ["a unit, for what its last household left", "unit", "ownBefore", 404],
    ["a unit, for a document already deleted", "unit", "ownRemoved", 404],
    ["the tenant rep, for a unit's document", "tenantRep", "own", 404],
    ["a system admin inside, for a unit's document", "systemAdminInside", "own", 404],
    ["a system admin outside, for a document of the building", "systemAdminOutside", "tenants", 400],
    ["a management rep, for a document shared with it", "mgmtRep", "everyone", 403],
    ["a management rep, for a document hidden from it", "mgmtRep", "reps", 403],
  ] as const)("is refused to %s", async (_who, viewer, key, status) => {
    const s = await scene();
    await s.signInAs[viewer]();
    const before = await everyRow();

    const response = await remove(s.docs[key].id);

    expect(response.status).toBe(status);
    expect(rowsChanged(before, await everyRow())).toEqual([]);
    expect(blob.del).not.toHaveBeenCalled();
    expect(store.has(s.docs[key].pathname)).toBe(true);
  });

  it.each([
    ["tenantRep", "tenants", false],
    ["tenantRep", "everyone", false],
    // The units were never shown this one: they are told a document went, and no more.
    ["tenantRep", "reps", true],
    ["systemAdminInside", "tenants", false],
  ] as const)("lets %s delete a document of the building for %s, and records it", async (viewer, key, restricted) => {
    const s = await scene();
    await s.signInAs[viewer]();
    const admin = viewer === "tenantRep" ? s.tenantRep : s.systemAdmin;

    const response = await remove(s.docs[key].id);

    expect(response.status).toBe(200);
    expect(store.has(s.docs[key].pathname)).toBe(false);
    expect(await prisma.vaultDocument.findUnique({ where: { id: s.docs[key].id } })).toBeNull();
    expect(await auditEntries()).toEqual([
      auditEntry({
        kind: "vault_document_deleted",
        buildingId: s.building.id,
        actorRole: admin.role,
        actorId: admin.id,
        subjectId: s.docs[key].id,
        restricted,
        details: { audience: { code: `vault_${key}` } },
      }),
    ]);
  });

  it("records nothing when an admin drops an upload nobody was ever shown", async () => {
    const s = await scene();
    await s.signInAs.tenantRep();

    expect((await remove(s.docs.buildingPending.id)).status).toBe(200);

    expect(await prisma.vaultDocument.findUnique({ where: { id: s.docs.buildingPending.id } })).toBeNull();
    expect(await auditEntries()).toEqual([]);
  });

  it.each([
    ["tenantRep", "everyone"],
    ["unit", "own"],
  ] as const)("hides a document %s deletes at once when the store cannot delete the file, and keeps the row until it can", async (keeper, key) => {
    const s = await scene();
    await s.signInAs[keeper]();
    blob.del.mockRejectedValueOnce(new Error("the store is down"));

    const response = await remove(s.docs[key].id);

    expect(response.status).toBe(200);
    // Gone for every reader, though the file is still there.
    for (const viewer of ["tenantRep", "mgmtRep", "unit"] as const) {
      await s.signInAs[viewer]();
      expect((await fetchFile(s.docs[key].id)).status).toBe(404);
      expect(pageText(await VaultPage())).not.toContain(s.docs[key].title);
    }
    const row = await prisma.vaultDocument.findUniqueOrThrow({ where: { id: s.docs[key].id } });
    expect(row.removedAt).toBeInstanceOf(Date);
    expect(store.has(s.docs[key].pathname)).toBe(true);

    // The next sweep finishes the job.
    await clearAbandonedDocuments();
    expect(store.has(s.docs[key].pathname)).toBe(false);
    expect(await prisma.vaultDocument.findUnique({ where: { id: s.docs[key].id } })).toBeNull();
  });

  describe("when the entry cannot be written", () => {
    beforeEach(refuseAuditEntries);
    afterEach(acceptAuditEntries);

    it("deletes nothing", async () => {
      const s = await scene();
      await s.signInAs.tenantRep();
      const before = await everyRow();

      await expect(remove(s.docs.tenants.id)).rejects.toThrow();

      expect(rowsChanged(before, await everyRow())).toEqual([]);
      expect(blob.del).not.toHaveBeenCalled();
      expect(store.has(s.docs.tenants.pathname)).toBe(true);
    });
  });
});

describe("PATCH /api/vault/[id]", () => {
  it.each([
    ["tenantRep", "tenants", "everyone"],
    ["tenantRep", "everyone", "reps"],
    ["tenantRep", "reps", "tenants"],
    ["systemAdminInside", "everyone", "tenants"],
  ] as const)("lets %s change who a document of the building is for, from %s to %s, and records it", async (viewer, from, to) => {
    const s = await scene();
    await s.signInAs[viewer]();
    const admin = viewer === "tenantRep" ? s.tenantRep : s.systemAdmin;

    const response = await setAudience(s.docs[from].id, to);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ id: s.docs[from].id, audience: to });
    expect((await prisma.vaultDocument.findUniqueOrThrow({ where: { id: s.docs[from].id } })).audience).toBe(to);
    // The units could read it before or can read it now, so they are told what changed.
    expect(await auditEntries()).toEqual([
      auditEntry({
        kind: "vault_audience_changed",
        buildingId: s.building.id,
        actorRole: admin.role,
        actorId: admin.id,
        subjectId: s.docs[from].id,
        details: { from: { code: `vault_${from}` }, to: { code: `vault_${to}` } },
      }),
    ]);
  });

  it("is what gives a management rep a document, and what takes it away again", async () => {
    const s = await scene();
    const asMgmtRep = async () => {
      await s.signInAs.mgmtRep();
      return (await fetchFile(s.docs.tenants.id)).status;
    };
    expect(await asMgmtRep()).toBe(404);

    await s.signInAs.tenantRep();
    await setAudience(s.docs.tenants.id, "everyone");
    expect(await asMgmtRep()).toBe(200);

    await s.signInAs.tenantRep();
    await setAudience(s.docs.tenants.id, "tenants");
    expect(await asMgmtRep()).toBe(404);
  });

  it("records nothing when the audience is already the one asked for", async () => {
    const s = await scene();
    await s.signInAs.tenantRep();
    const before = await everyRow();

    const response = await setAudience(s.docs.tenants.id, "tenants");

    expect(response.status).toBe(200);
    expect(rowsChanged(before, await everyRow())).toEqual([]);
  });

  it.each([
    ["a unit, for a document of the building", "unit", "tenants", "everyone", 403],
    ["a unit, for its own document", "unit", "own", "everyone", 403],
    ["a management rep, for a document hidden from it", "mgmtRep", "reps", "everyone", 403],
    ["a management rep, for a document shared with it", "mgmtRep", "everyone", "everyone", 403],
    ["a system admin outside", "systemAdminOutside", "tenants", "everyone", 400],
    // A unit's document is for that unit. No admin can widen that.
    ["the tenant rep, for a unit's document", "tenantRep", "own", "everyone", 404],
    ["a system admin inside, for a unit's document", "systemAdminInside", "own", "tenants", 404],
    ["the tenant rep, for an upload that was never confirmed", "tenantRep", "buildingPending", "reps", 404],
    ["the tenant rep, for a deleted document", "tenantRep", "buildingRemoved", "reps", 404],
    ["the tenant rep, with an audience that does not exist", "tenantRep", "tenants", "public", 400],
    ["the tenant rep, with no audience", "tenantRep", "tenants", undefined, 400],
    ["the tenant rep, with a list of audiences", "tenantRep", "tenants", ["everyone"], 400],
  ] as const)("is refused to %s", async (_who, viewer, key, audience, status) => {
    const s = await scene();
    await s.signInAs[viewer]();
    const before = await everyRow();

    const response = await setAudience(s.docs[key].id, audience);

    expect(response.status).toBe(status);
    expect(rowsChanged(before, await everyRow())).toEqual([]);
  });

  it("refuses a body that is not JSON", async () => {
    const s = await scene();
    await s.signInAs.tenantRep();
    const request = new NextRequest(`http://localhost:3000/api/vault/${s.docs.tenants.id}`, { method: "PATCH", body: "{not json" });

    expect((await changeAudience(request, at(s.docs.tenants.id))).status).toBe(400);
  });

  describe("when the entry cannot be written", () => {
    beforeEach(refuseAuditEntries);
    afterEach(acceptAuditEntries);

    it("changes nothing", async () => {
      const s = await scene();
      await s.signInAs.tenantRep();
      const before = await everyRow();

      await expect(setAudience(s.docs.tenants.id, "everyone")).rejects.toThrow();

      expect(rowsChanged(before, await everyRow())).toEqual([]);
    });
  });
});

describe("What the audit log says about the vault", () => {
  const logFor = async (signIn: () => Promise<unknown>) => {
    await signIn();
    const log = await readAuditLog((await getSession())!);
    return log!.lines.map((line) => ({ kind: line.kind, ...auditWording(line, appStrings) }));
  };

  it("never holds the name of a file", async () => {
    const s = await scene();
    await s.signInAs.tenantRep();
    await setAudience(s.docs.tenants.id, "everyone");
    await remove(s.docs.tenants.id);
    await remove(s.docs.reps.id);

    const kept = JSON.stringify(await prisma.auditLogEntry.findMany());
    expect(await auditEntries()).toHaveLength(3);
    for (const key of ["tenants", "reps"] as const) {
      expect(kept).not.toContain(s.docs[key].title);
      expect(kept).not.toContain(s.docs[key].pathname);
    }
  });

  it("tells every reader of the log who a document was for, when the units could read it", async () => {
    const s = await scene();
    await s.signInAs.tenantRep();
    await setAudience(s.docs.tenants.id, "everyone");
    await remove(s.docs.tenants.id);

    const expected = [
      { kind: "vault_document_deleted", actor: "Tenant rep", action: "Deleted a document from the building's vault", detail: "It was for: tenants and management" },
      { kind: "vault_audience_changed", actor: "Tenant rep", action: "Changed who a document in the building's vault is for", detail: "From all tenants to tenants and management" },
    ];
    expect(await logFor(s.signInAs.unit)).toEqual(expected);
    expect(await logFor(s.signInAs.neighbor)).toEqual(expected);
    expect(await logFor(s.signInAs.tenantRep)).toEqual(expected);
  });

  it("tells the units only that a document went, when it was for the tenant rep alone", async () => {
    const s = await scene();
    await s.signInAs.tenantRep();
    await remove(s.docs.reps.id);

    const action = "Deleted a document from the building's vault";
    expect(await logFor(s.signInAs.unit)).toEqual([{ kind: "vault_document_deleted", actor: "Tenant rep", action, detail: null }]);
    expect(await logFor(s.signInAs.tenantRep)).toEqual([
      { kind: "vault_document_deleted", actor: "Tenant rep", action, detail: "It was for: the tenant rep only" },
    ]);
    expect(await logFor(s.signInAs.systemAdminInside)).toEqual([
      { kind: "vault_document_deleted", actor: "Tenant rep", action, detail: "It was for: the tenant rep only" },
    ]);
  });
});

describe("A rotated door code", () => {
  it("leaves the last household's documents to nobody: the new one starts with an empty vault", async () => {
    const s = await scene();
    await prisma.vaultDocument.deleteMany({ where: { id: { not: s.docs.own.id } } });
    for (let n = 0; n < 9; n++) await createVaultDocument(store, { unit: s.unit }, { sizeBytes: 50 * MB });
    const left = await vaultRows();
    await s.signInAs.unit();
    expect((await fetchFile(s.docs.own.id)).status).toBe(200);

    await s.signInAs.tenantRep();
    const rotated = await rotateQrCode(apiRequest(`/api/admin/units/${s.unit.id}/rotate`, { method: "POST" }), at(s.unit.id));
    expect(rotated.status).toBe(200);
    // Someone registers the unit again: the same row, a new account.
    const unit = await prisma.unit.update({ where: { id: s.unit.id }, data: { isRegistered: true } });
    await signInAsUnit(unit);

    expect((await fetchFile(s.docs.own.id)).status).toBe(404);
    expect((await remove(s.docs.own.id)).status).toBe(404);
    expect(panels(await VaultPage())[0]).toMatchObject({ kind: "unit", documents: [], usage: { usedBytes: 0 } });
    expect(blob.get).toHaveBeenCalledTimes(1);

    // Their room is their own, and their first upload clears out what was left behind.
    expect((await authorize({ ...PDF, size: 50 * MB })).status).toBe(201);
    expect((await vaultRows()).map((row) => row.unitId)).toEqual([unit.id]);
    for (const row of left) expect(store.has(row.pathname)).toBe(false);
  });
});

describe("clearAbandonedDocuments()", () => {
  it("removes, file first, what nobody can reach any more, and nothing else", async () => {
    const s = await scene();
    const longAgo = new Date(Date.now() - 25 * 60 * 60 * 1000);
    const almostADay = new Date(Date.now() - 23 * 60 * 60 * 1000);
    const gone = await createBuilding();
    const goneUnit = await createUnit(gone.id);
    // A unit that is removed from a building that stays.
    const removedUnit = await createUnit(s.building.id);
    const abandoned = {
      ofRemovedUnit: await createVaultDocument(store, { unit: removedUnit }),
      stalePending: await createVaultDocument(store, { unit: s.unit }, { storedAt: null, createdAt: longAgo }),
      staleBuildingPending: await createVaultDocument(store, { buildingId: s.building.id, audience: "reps" }, { storedAt: null, createdAt: longAgo }),
      ofGoneUnit: await createVaultDocument(store, { unit: goneUnit }),
      ofGoneBuilding: await createVaultDocument(store, { buildingId: gone.id, audience: "tenants" }),
    };
    const kept = {
      freshPending: await createVaultDocument(store, { unit: s.unit }, { storedAt: null, createdAt: almostADay }),
      oldStored: await createVaultDocument(store, { unit: s.unit }, { createdAt: longAgo }),
    };
    await prisma.building.delete({ where: { id: gone.id } });
    await prisma.unit.delete({ where: { id: removedUnit.id } });

    const removed = await clearAbandonedDocuments();

    const expectedGone = [s.docs.ownRemoved, s.docs.buildingRemoved, s.docs.ownBefore, ...Object.values(abandoned)];
    const expectedKept = [s.docs.own, s.docs.neighbors, s.docs.reps, s.docs.tenants, s.docs.everyone, s.docs.ownPending, s.docs.buildingPending, ...Object.values(kept)];
    expect(removed).toBe(expectedGone.length);
    expect((await vaultRows()).map((row) => row.id).sort()).toEqual(expectedKept.map((row) => row.id).sort());
    expect([...store.keys()].sort()).toEqual(expectedKept.map((row) => row.pathname).sort());
  });

  it("keeps the row of a file the store would not delete", async () => {
    const s = await scene();
    blob.del.mockRejectedValue(new Error("the store is down"));
    const before = await everyRow();

    expect(await clearAbandonedDocuments()).toBe(0);

    expect(rowsChanged(before, await everyRow())).toEqual([]);
    expect(store.has(s.docs.ownRemoved.pathname)).toBe(true);
  });

  it("runs after an upload is authorized", async () => {
    const s = await scene();
    await s.signInAs.neighbor();

    expect((await authorize(PDF)).status).toBe(201);

    expect(await prisma.vaultDocument.findUnique({ where: { id: s.docs.ownRemoved.id } })).toBeNull();
    expect(store.has(s.docs.ownRemoved.pathname)).toBe(false);
    expect(store.has(s.docs.own.pathname)).toBe(true);
  });
});

describe("The table vault_documents", () => {
  it("refuses a document that is a unit's and the building's at once, or nobody's", async () => {
    const building = await createBuilding();
    const unit = await createUnit(building.id);
    const row = { buildingId: building.id, title: "x", contentType: "application/pdf", sizeBytes: 1 };
    const insert = (owner: object, n: number) => prisma.vaultDocument.create({ data: { ...row, ...owner, pathname: `vault/check/${n}.pdf` } });

    await expect(insert({ unitId: unit.id, ownerSince: unit.qrTokenCreatedAt, audience: "everyone" }, 1)).rejects.toThrow(/vault_documents_owner/);
    await expect(insert({}, 2)).rejects.toThrow(/vault_documents_owner/);
    await expect(insert({ unitId: unit.id }, 3)).rejects.toThrow(/vault_documents_owner/);
    await expect(insert({ ownerSince: unit.qrTokenCreatedAt, audience: "reps" }, 4)).rejects.toThrow(/vault_documents_owner/);

    await insert({ unitId: unit.id, ownerSince: unit.qrTokenCreatedAt }, 5);
    await insert({ audience: "reps" }, 6);
    expect(await vaultRows()).toHaveLength(2);
  });
});

describe.each([
  ["no token", {}],
  ["a token that names no store", { VAULT_READ_WRITE_TOKEN: "not-a-blob-token", BLOB_READ_WRITE_TOKEN: "vercel_blob_rw_PhotoStore123_notarealsecret" }],
  // The photo store is public: whoever has a file's address can read it.
  ["the token of the store the photos are in", { VAULT_READ_WRITE_TOKEN: VAULT_TOKEN, BLOB_READ_WRITE_TOKEN: "vercel_blob_rw_VaultStore456_anothersecret" }],
])("Without a private store (%s)", (_why, env) => {
  beforeEach(() => {
    vi.stubEnv("VAULT_READ_WRITE_TOKEN", "");
    for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
  });

  it("the page says the vault is not set up yet, and offers no upload", async () => {
    const s = await scene();
    for (const viewer of ["unit", "tenantRep", "mgmtRep"] as const) {
      await s.signInAs[viewer]();

      const page = await VaultPage();

      expect(pageText(page)).toContain(appStrings.vault_not_set_up);
      for (const panel of panels(page)) expect(panel.configured).toBe(false);
    }
  });

  it("every route that needs the store says so, and touches neither the store nor a row", async () => {
    const s = await scene();
    const before = await everyRow();
    const notSetUp = { error: "The document vault is not set up yet." };

    await s.signInAs.unit();
    for (const response of [await authorize(PDF), await fetchFile(s.docs.own.id), await confirm(s.docs.ownPending.id), await remove(s.docs.own.id)]) {
      expect(response.status).toBe(503);
      expect(await response.json()).toEqual(notSetUp);
    }
    await s.signInAs.tenantRep();
    expect((await authorize(PDF)).status).toBe(503);
    expect((await remove(s.docs.tenants.id)).status).toBe(503);

    // The sweep has deleted documents to clear here, and no store of the vault's to clear
    // them from: it does not look for them, and deletes nowhere else.
    const looked = vi.spyOn(prisma.vaultDocument, "findMany");
    expect(await clearAbandonedDocuments()).toBe(0);
    expect(looked).not.toHaveBeenCalled();
    expect(await removeDocuments([s.docs.ownRemoved])).toBe(0);

    // Signing in twice added two sessions. Nothing else is different.
    expect(rowsChanged(before, await everyRow()).filter((change) => change.table !== "sessions")).toEqual([]);
    for (const call of [blob.get, blob.head, blob.del, blob.clientToken]) expect(call).not.toHaveBeenCalled();
  });

  it("still refuses whoever it would refuse with one", async () => {
    const s = await scene();

    expect((await authorize(PDF)).status).toBe(401);
    await s.signInAs.mgmtRep();
    expect((await authorize(PDF)).status).toBe(403);
    expect((await remove(s.docs.everyone.id)).status).toBe(403);
  });
});
