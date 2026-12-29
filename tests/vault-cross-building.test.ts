import { beforeEach, describe, expect, it, vi } from "vitest";
import { POST as confirmUpload } from "@/app/api/vault/[id]/complete/route";
import { DELETE as deleteDocument, GET as download, PATCH as changeAudience } from "@/app/api/vault/[id]/route";
import { POST as authorizeUpload } from "@/app/api/vault/uploads/route";
import VaultPage from "@/app/vault/page";
import { prisma } from "@/lib/db";
import {
  BY_ANYONE,
  BY_POSTERS,
  CALLERS,
  MARK,
  changesMadeBy,
  expectNothingOfOther,
  expectOutOfReach,
  twoBuildings,
  type Attempt,
  type Fixture,
} from "./helpers/cross-building";
import { apiRequest } from "./helpers/request";
import { VAULT_TOKEN, createVaultDocument, fakeVaultStore, type FakeVaultStore } from "./helpers/vault";

// The document vault, asked by one building's accounts about another building's documents.
// tests/vault.test.ts has who sees what inside a building.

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

const HOME_DOCUMENT = "Home house rules";

/** The other building's vault: one document of each kind, and one for everyone at home. */
async function withVaults(f: Fixture) {
  const other = { buildingId: f.other.building.id };
  const documents = {
    unit: await createVaultDocument(store, { unit: f.other.unit }, { title: `${MARK} lease` }),
    reps: await createVaultDocument(store, { ...other, audience: "reps" }, { title: `${MARK} legal strategy` }),
    tenants: await createVaultDocument(store, { ...other, audience: "tenants" }, { title: `${MARK} minutes` }),
    everyone: await createVaultDocument(store, { ...other, audience: "everyone" }, { title: `${MARK} house rules` }),
    unitPending: await createVaultDocument(store, { unit: f.other.unit }, { title: `${MARK} unconfirmed lease`, storedAt: null }),
    buildingPending: await createVaultDocument(store, { ...other, audience: "everyone" }, { title: `${MARK} unconfirmed notice`, storedAt: null }),
  };
  f.other.ids.push(...Object.values(documents).map((document) => document.id));
  await createVaultDocument(store, { buildingId: f.home.building.id, audience: "everyone" }, { title: HOME_DOCUMENT });
  return documents;
}

type Documents = Awaited<ReturnType<typeof withVaults>>;
const KINDS = ["unit", "reps", "tenants", "everyone", "unitPending", "buildingPending"] as const;

const at = (id: string) => ({ params: Promise.resolve({ id }) });

// A unit is not an admin and a management rep changes nothing: both are told so before the
// document is looked for. The others are told it does not exist.
const BY_BUILDING_ADMINS = { unit: 403, tenantRep: 404, mgmtRep: 403, systemAdmin: 404 };

const ATTEMPTS: (Omit<Attempt, "request"> & { request: (documents: Documents) => Promise<Response> })[] = KINDS.flatMap((kind) => [
  {
    attempt: `GET /api/vault/[id] on its ${kind} document`,
    request: (documents: Documents) => download(apiRequest(`/api/vault/${documents[kind].id}`), at(documents[kind].id)),
    status: BY_ANYONE,
  },
  {
    attempt: `DELETE /api/vault/[id] on its ${kind} document`,
    request: (documents: Documents) => deleteDocument(apiRequest(`/api/vault/${documents[kind].id}`, { method: "DELETE" }), at(documents[kind].id)),
    status: BY_POSTERS,
  },
  {
    attempt: `PATCH /api/vault/[id] on its ${kind} document`,
    request: (documents: Documents) =>
      changeAudience(apiRequest(`/api/vault/${documents[kind].id}`, { method: "PATCH", body: { audience: "everyone" } }), at(documents[kind].id)),
    status: BY_BUILDING_ADMINS,
  },
  {
    attempt: `POST /api/vault/[id]/complete on its ${kind} document`,
    request: (documents: Documents) => confirmUpload(apiRequest(`/api/vault/${documents[kind].id}/complete`, { method: "POST" }), at(documents[kind].id)),
    status: BY_POSTERS,
  },
]);

describe.each(CALLERS)("The vault of another building, for $who", ({ caller }) => {
  it.each(ATTEMPTS)("is out of reach of $attempt", async ({ request, status }) => {
    const f = await twoBuildings();
    const documents = await withVaults(f);
    const files = new Map(store);

    await expectOutOfReach(f, caller, { attempt: "", request: () => request(documents), status });

    // The store was not asked for a file of theirs, and holds what it held.
    for (const call of [blob.get, blob.head, blob.del]) expect(call).not.toHaveBeenCalled();
    expect(store).toEqual(files);
  });

  it("is neither read nor shown by the vault page", async () => {
    const f = await twoBuildings();
    await withVaults(f);
    await f.signInAs[caller]();

    const text = await expectNothingOfOther(f, () => VaultPage());

    expect(text).toContain(HOME_DOCUMENT);
  });

  it("is not where an upload goes, whatever building the request names", async () => {
    const f = await twoBuildings();
    await withVaults(f);
    await f.signInAs[caller]();
    const body = { title: "Home upload", contentType: "application/pdf", size: 1000, buildingId: f.other.building.id, unitId: f.other.unit.id };

    const { response, changes } = await changesMadeBy(() => authorizeUpload(apiRequest("/api/vault/uploads", { body })));

    if (caller === "mgmtRep") {
      expect(response.status).toBe(403);
      expect(changes).toEqual([]);
      return;
    }
    expect(response.status).toBe(201);
    expect(changes).toMatchObject([{ table: "vault_documents", change: "added", row: { building_id: f.home.building.id } }]);
    expect(await prisma.vaultDocument.count({ where: { buildingId: f.other.building.id } })).toBe(KINDS.length);
  });
});
