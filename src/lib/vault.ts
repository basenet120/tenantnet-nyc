import { randomUUID } from "node:crypto";
import { del } from "@vercel/blob";
import type { Prisma, VaultAudience } from "@/generated/prisma/client";
import type { SessionData } from "./auth";
import { prisma } from "./db";
import { can, onTenantSide, viewerFor, type AdminViewer } from "./permissions";
import { accountStart } from "./post-filters";
import { VAULT_LIMITS, VAULT_TYPES } from "./vault-limits";

// The document vault: files kept in a private Blob store, one row each in vault_documents.
//
// 1. A document is a unit's own or the building's. A unit's is for that unit's account and
//    nobody else: no admin is shown it, or told that it exists. A building's is for the
//    audience its uploader chose: the tenant rep only, all tenants, or tenants and
//    management.
// 2. Who may see one is vaultWhere(), and who keeps one (uploads, deletes) is
//    keptVaultWhere(). Every page and route goes through them.
// 3. A file is never reachable by its address. The store is private: only the server, with
//    VAULT_READ_WRITE_TOKEN, can read it, and it hands the bytes to whoever passed the rule.
// 4. A row is the only record that a file is in the store, so the file is deleted first
//    and the row after it. A deleted document is hidden at once (`removedAt`) and its row
//    stays until the store has let go of the file.

type Session = NonNullable<SessionData>;

/**
 * Whoever is asking the vault for something. A unit says since when it has had its door
 * code (`since`, as in PostViewer): that is when its account began. Rotating the code
 * starts a new account, and the documents of the one before are not the new one's.
 */
export type VaultViewer = { type: "unit"; unitId: string; buildingId: string; since: Date } | AdminViewer;

/** The session as the vault's rules read it: a unit's carries `since` already. */
export async function vaultViewer(session: Session): Promise<VaultViewer> {
  if (session.type === "admin") return viewerFor(session, session.buildingId);
  return { type: "unit", unitId: session.unitId, buildingId: session.buildingId, since: session.since };
}

const NO_DOCUMENTS: Prisma.VaultDocumentWhereInput = { id: { in: [] } };

/**
 * THE rule for which documents a viewer may see. Every page, route and count that reads
 * the vault filters through it. Combine it with other conditions through AND.
 *
 * - A unit sees its own documents, and the building's that are for all tenants or for
 *   everyone.
 * - An admin whose role holds "keep_vault" (the tenant rep) sees every document of the
 *   building, and none of any unit's.
 * - Any other admin on the tenant side sees the building's documents that are for all
 *   tenants or for everyone, as a unit does, and none of any unit's.
 * - A system admin sees what a tenant rep does in the building it has entered. With no
 *   building entered it sees nothing: there is no vault of every building.
 * - An admin on the management side is the party tenants organize against: only the
 *   building's documents someone on the tenant side chose to share with it. The side is
 *   asked first, and a viewer whose side is missing or unknown is given the same.
 *
 * Nobody sees an upload the server has not confirmed, or a deleted document.
 */
export function vaultWhere(viewer: VaultViewer): Prisma.VaultDocumentWhereInput {
  // There is no vault of every building: a viewer that names no building is shown nothing.
  if (typeof viewer.buildingId !== "string" || !viewer.buildingId) return NO_DOCUMENTS;
  const stored = { buildingId: viewer.buildingId, storedAt: { not: null }, removedAt: null };
  if (viewer.type === "unit") {
    const forAllTenants = { unitId: null, audience: { in: ["tenants", "everyone"] } } satisfies Prisma.VaultDocumentWhereInput;
    const since = accountStart(viewer);
    // A unit that does not say which of its accounts is asking is shown none of its own.
    if (!since) return { ...stored, ...forAllTenants };
    return { ...stored, OR: [{ unitId: viewer.unitId, ownerSince: since }, forAllTenants] };
  }
  if (!onTenantSide(viewer)) return { ...stored, unitId: null, audience: "everyone" };
  if (can(viewer, "keep_vault")) return { ...stored, unitId: null };
  return { ...stored, unitId: null, audience: { in: ["tenants", "everyone"] } };
}

/**
 * What a viewer keeps in the vault, besides reading it: its unit's documents, the
 * building's, or nothing. An admin keeps the building's with the permission "keep_vault",
 * which no role on the management side can hold.
 */
export function vaultKeeper(viewer: VaultViewer): "unit" | "building" | null {
  if (viewer.type === "unit") return "unit";
  return can(viewer, "keep_vault") ? "building" : null;
}

/**
 * The documents a viewer keeps: the ones it may add to, confirm and delete, and whose
 * sizes count against its room. Uploads that are not confirmed yet are among them; deleted
 * documents are not. An admin keeps the building's documents and never a unit's.
 */
export function keptVaultWhere(viewer: VaultViewer): Prisma.VaultDocumentWhereInput {
  const keeper = vaultKeeper(viewer);
  if (!keeper || typeof viewer.buildingId !== "string" || !viewer.buildingId) return NO_DOCUMENTS;
  if (viewer.type === "unit") {
    const since = accountStart(viewer);
    return since ? { buildingId: viewer.buildingId, unitId: viewer.unitId, ownerSince: since, removedAt: null } : NO_DOCUMENTS;
  }
  return { buildingId: viewer.buildingId, unitId: null, removedAt: null };
}

// ─── The store ───────────────────────────────────────────

/** What every route that needs the store answers, with 503, when there is none. */
export const VAULT_NOT_SET_UP = "The document vault is not set up yet.";

/**
 * The read-write token of the private Blob store, or null when the vault is not set up.
 * Photos are in a public store, where whoever has a file's address can read it: a token
 * for that store is refused here, so a document can never be put there by a mistake in the
 * project's settings.
 */
export function vaultToken(): string | null {
  const token = process.env.VAULT_READ_WRITE_TOKEN;
  const storeId = token?.startsWith("vercel_blob_rw_") ? token.split("_")[3] : undefined;
  if (!token || !storeId) return null;
  if (storeId === process.env.BLOB_READ_WRITE_TOKEN?.split("_")[3]) return null;
  return token;
}

/** How much a viewer's documents take, and how many there are. */
export async function vaultUsage(where: Prisma.VaultDocumentWhereInput, db: Prisma.TransactionClient = prisma) {
  const rows = await db.vaultDocument.findMany({ where, select: { sizeBytes: true } });
  return { usedBytes: rows.reduce((sum, row) => sum + row.sizeBytes, 0), documents: rows.length };
}

/** The room a viewer has for the documents it keeps. */
export function vaultQuota(viewer: VaultViewer) {
  return viewer.type === "unit"
    ? { bytes: VAULT_LIMITS.unitQuotaBytes, documents: VAULT_LIMITS.unitMaxDocuments }
    : { bytes: VAULT_LIMITS.buildingQuotaBytes, documents: VAULT_LIMITS.buildingMaxDocuments };
}

/**
 * Makes the row for an upload that is about to start, or returns null when the viewer has
 * no room for it. The row holds the room until the upload is confirmed or dropped. The
 * file's address is chosen here: nothing in it comes from the uploader.
 */
export async function reserveUpload(
  viewer: VaultViewer,
  file: { title: string; contentType: string; sizeBytes: number; audience: VaultAudience | null },
) {
  const { buildingId } = viewer;
  if (!vaultKeeper(viewer) || !buildingId) return null;
  const kept = keptVaultWhere(viewer);
  const quota = vaultQuota(viewer);
  const owner = viewer.type === "unit" ? { unitId: viewer.unitId, ownerSince: viewer.since } : { audience: file.audience };
  const vault = viewer.type === "unit" ? viewer.unitId : "building";

  return prisma.$transaction(async (tx) => {
    // One at a time for each vault: two uploads started together cannot both take the last of the room.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`vault:${buildingId}:${vault}`}))`;
    const usage = await vaultUsage(kept, tx);
    if (usage.documents >= quota.documents || usage.usedBytes + file.sizeBytes > quota.bytes) return null;

    const id = randomUUID();
    return tx.vaultDocument.create({
      data: {
        id,
        buildingId,
        ...owner,
        title: file.title,
        contentType: file.contentType,
        sizeBytes: file.sizeBytes,
        pathname: `vault/${buildingId}/${vault}/${id}.${VAULT_TYPES[file.contentType]}`,
      },
    });
  });
}

/**
 * Deletes the files of `documents` from the store, then their rows, and says how many
 * went. A row whose file the store would not delete stays for clearAbandonedDocuments()
 * to try again: hide a document first (`removedAt`), then hand it here.
 */
export async function removeDocuments(documents: { id: string; pathname: string }[]): Promise<number> {
  // Only ever with the vault's own token. Without one the Blob client would fall back to
  // BLOB_READ_WRITE_TOKEN, the photo store's, and delete there.
  const token = vaultToken();
  if (!token) return 0;
  let removed = 0;
  for (const document of documents) {
    try {
      await del(document.pathname, { token });
    } catch {
      // No name and no address in the log: either can say as much as the file.
      console.error("[vault] The store did not delete a file. Its row is kept and it will be tried again.");
      continue;
    }
    await prisma.vaultDocument.deleteMany({ where: { id: document.id } });
    removed++;
  }
  return removed;
}

/**
 * Removes what nobody can reach any more, files first: deleted documents whose file is
 * still in the store, uploads that were authorized and never confirmed, what a unit's last
 * household left when its door code was rotated, and the documents of a unit or a building
 * that no longer exists. Runs after each upload is authorized; safe to call at any time.
 */
export async function clearAbandonedDocuments(): Promise<number> {
  // Without the vault's own store nothing can be deleted, so nothing is looked for.
  if (!vaultToken()) return 0;
  const longAgo = new Date(Date.now() - VAULT_LIMITS.abandonedAfterHours * 60 * 60 * 1000);
  const pick = { id: true, pathname: true } as const;
  const [dropped, ownerless] = await Promise.all([
    prisma.vaultDocument.findMany({
      where: { OR: [{ removedAt: { not: null } }, { storedAt: null, createdAt: { lt: longAgo } }] },
      select: pick,
      take: 100,
    }),
    // Prisma cannot compare a column with one of another table, and the vault has no relations.
    prisma.$queryRaw<{ id: string; pathname: string }[]>`
      SELECT d."id", d."pathname"
      FROM "vault_documents" d
      LEFT JOIN "buildings" b ON b."id" = d."building_id"
      LEFT JOIN "units" u ON u."id" = d."unit_id"
      WHERE b."id" IS NULL
         OR (d."unit_id" IS NOT NULL AND (u."id" IS NULL OR u."qr_token_created_at" <> d."owner_since"))
      LIMIT 100`,
  ]);
  const abandoned = new Map([...dropped, ...ownerless].map((document) => [document.id, document]));
  return removeDocuments([...abandoned.values()]);
}

/**
 * The Content-Disposition of a download: always an attachment, named after the document.
 * The title is the uploader's, so nothing of it reaches the header as written.
 */
export function downloadDisposition(document: { title: string; contentType: string }): string {
  const extension = VAULT_TYPES[document.contentType] ?? "bin";
  const title = document.title.replace(/[\u0000-\u001f\u007f/\\]/g, "-");
  const name = title.toLowerCase().endsWith(`.${extension}`) ? title : `${title}.${extension}`;
  const encoded = encodeURIComponent(name).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="document.${extension}"; filename*=UTF-8''${encoded}`;
}
