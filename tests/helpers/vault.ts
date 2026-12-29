import { randomUUID } from "node:crypto";
import type { Mock } from "vitest";
import type { Prisma, VaultAudience } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";

// For the tests of the document vault (src/lib/vault.ts). Nothing is sent to Vercel Blob:
// the test file replaces the two modules the vault calls, and `fakeVaultStore` makes the
// replacements answer the way a private store would, from a list of files kept here.
//
// vi.mock cannot be shared, so a test file starts with:
//
//   const blob = vi.hoisted(() => {
//     class BlobNotFoundError extends Error {}
//     return { get: vi.fn(), head: vi.fn(), del: vi.fn(), clientToken: vi.fn(), BlobNotFoundError };
//   });
//   vi.mock("@vercel/blob", () => ({ get: blob.get, head: blob.head, del: blob.del, BlobNotFoundError: blob.BlobNotFoundError }));
//   vi.mock("@vercel/blob/client", () => ({ generateClientTokenFromReadWriteToken: blob.clientToken }));
//
//   let store: FakeVaultStore;
//   beforeEach(() => {
//     vi.stubEnv("VAULT_READ_WRITE_TOKEN", VAULT_TOKEN);
//     store = fakeVaultStore(blob);
//   });

/** What a test sets VAULT_READ_WRITE_TOKEN to. It is the token of no store. */
export const VAULT_TOKEN = "vercel_blob_rw_VaultStore456_notarealsecret";

/** What every file in the fake store holds, so that a test can tell it was served. */
export const FILE_BYTES = "the bytes of a stored document";

type BlobMocks = { get: Mock; head: Mock; del: Mock; clientToken: Mock; BlobNotFoundError: new () => Error };

export type FakeVaultStore = Map<string, { size: number; contentType: string }>;

/** Makes the mocked Blob client answer from a store that holds the files in the returned map. */
export function fakeVaultStore(blob: BlobMocks): FakeVaultStore {
  const files: FakeVaultStore = new Map();
  blob.clientToken.mockImplementation(async ({ pathname }: { pathname: string }) => `vercel_blob_client_for:${pathname}`);
  blob.head.mockImplementation(async (pathname: string) => {
    const file = files.get(pathname);
    if (!file) throw new blob.BlobNotFoundError();
    return { pathname, ...file };
  });
  blob.get.mockImplementation(async (pathname: string) => {
    const file = files.get(pathname);
    if (!file) return null;
    // What is served is FILE_BYTES whatever size the row claims, so the stream says its own length.
    return { statusCode: 200, stream: new Response(FILE_BYTES).body, blob: { pathname, ...file, size: FILE_BYTES.length } };
  });
  blob.del.mockImplementation(async (pathname: string) => {
    files.delete(pathname);
  });
  return files;
}

let sequence = 0;

type Owner =
  | { unit: { id: string; buildingId: string; qrTokenCreatedAt: Date } }
  | { buildingId: string; audience: VaultAudience };

/**
 * A stored document, with its file in the fake store: a unit's own, or the building's for
 * an audience. Pass `storedAt: null` for an upload that was never confirmed, `removedAt`
 * for one that was deleted and whose file is still there.
 */
export async function createVaultDocument(
  store: FakeVaultStore,
  owner: Owner,
  overrides: Partial<Prisma.VaultDocumentUncheckedCreateInput> = {},
) {
  const n = ++sequence;
  const id = randomUUID();
  const of =
    "unit" in owner
      ? { buildingId: owner.unit.buildingId, unitId: owner.unit.id, ownerSince: owner.unit.qrTokenCreatedAt }
      : { buildingId: owner.buildingId, audience: owner.audience };
  const document = await prisma.vaultDocument.create({
    data: {
      id,
      ...of,
      title: `Document ${n}`,
      contentType: "application/pdf",
      sizeBytes: 1000,
      pathname: `vault/${of.buildingId}/${"unitId" in of ? of.unitId : "building"}/${id}.pdf`,
      storedAt: new Date(),
      ...overrides,
    },
  });
  store.set(document.pathname, { size: document.sizeBytes, contentType: document.contentType });
  return document;
}

/** Every row of the vault, oldest first. */
export const vaultRows = () => prisma.vaultDocument.findMany({ orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
