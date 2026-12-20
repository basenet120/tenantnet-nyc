import { NextResponse } from "next/server";
import { get } from "@vercel/blob";
import type { VaultAudience } from "@/generated/prisma/client";
import { audited } from "@/lib/audit-log";
import { getSession } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { callerKey, enforceRateLimitFor } from "@/lib/rate-limit";
import {
  VAULT_NOT_SET_UP,
  downloadDisposition,
  keptVaultWhere,
  removeDocuments,
  vaultKeeper,
  vaultToken,
  vaultViewer,
  vaultWhere,
} from "@/lib/vault";
import { VAULT_AUDIENCES } from "@/lib/vault-limits";

// Each file is read from the store and sent through this server, up to 50 MB at a time.
const DOWNLOAD_RATE_LIMIT = { limit: 120, windowMs: 60 * 60 * 1000 };

type Context = { params: Promise<{ id: string }> };

/**
 * The file of one document, for whoever may see it: the session and the rule are checked
 * first, and then the bytes themselves are sent. There is no link to hand on or to expire.
 * A document the caller may not see is not found, like one that does not exist.
 */
export async function GET(_request: Request, { params }: Context) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const token = vaultToken();
  if (!token) {
    return NextResponse.json({ error: VAULT_NOT_SET_UP }, { status: 503 });
  }

  const limited = enforceRateLimitFor(callerKey(session), "vault-download", DOWNLOAD_RATE_LIMIT);
  if (limited) {
    return NextResponse.json(
      { error: "Too many downloads. Please try again later." },
      { status: 429, headers: { "Retry-After": String(limited.retryAfterSeconds) } },
    );
  }

  const { id } = await params;
  const document = await prisma.vaultDocument.findFirst({
    where: { AND: [{ id }, vaultWhere(await vaultViewer(session))] },
    select: { pathname: true, title: true, contentType: true },
  });
  if (!document) {
    return NextResponse.json({ error: "Document not found" }, { status: 404 });
  }

  // What the store says when it fails is not passed on, and neither name nor address is logged.
  const file = await get(document.pathname, { access: "private", token }).catch(() => "unreachable" as const);
  if (file === "unreachable") {
    console.error("[vault] The store could not be read.");
    return NextResponse.json({ error: "The document could not be read. Please try again." }, { status: 502 });
  }
  if (file?.statusCode !== 200) {
    console.error("[vault] A document's file is not in the store.");
    return NextResponse.json({ error: "Document not found" }, { status: 404 });
  }

  return new Response(file.stream, {
    headers: {
      // The type recorded when the upload was authorized, never one worked out from the bytes.
      "Content-Type": document.contentType,
      ...(file.blob.size > 0 && { "Content-Length": String(file.blob.size) }),
      // Always a download: a file from the vault is never rendered on this site's origin.
      "Content-Disposition": downloadDisposition(document),
      "Content-Security-Policy": "default-src 'none'; sandbox",
      "X-Content-Type-Options": "nosniff",
      // Not kept by the browser, and never by anything between it and this server.
      "Cache-Control": "private, no-store",
    },
  });
}

/**
 * Changes who a document of the building is for. Only the building's tenant-side admins
 * can, and only for the building's documents: a unit's document has no audience to widen.
 */
export async function PATCH(request: Request, { params }: Context) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const viewer = await vaultViewer(session);
  if (session.type !== "admin" || vaultKeeper(viewer) !== "building") {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  if (!viewer.buildingId) {
    return NextResponse.json({ error: "Enter a building first" }, { status: 400 });
  }

  const body: unknown = await request.json().catch(() => null);
  const audience = body !== null && typeof body === "object" ? (body as { audience?: unknown }).audience : undefined;
  if (!VAULT_AUDIENCES.includes(audience as VaultAudience)) {
    return NextResponse.json({ error: "Invalid audience" }, { status: 400 });
  }
  const to = audience as VaultAudience;

  const { id } = await params;
  const changed = await audited(session, async (tx, record) => {
    const document = await tx.vaultDocument.findFirst({
      where: { AND: [{ id }, keptVaultWhere(viewer), { storedAt: { not: null } }] },
      select: { buildingId: true, audience: true },
    });
    if (!document) return false;
    if (document.audience === to) return true;
    // The units could read the document before the change or can read it after: who it was
    // for and who it is for now are told to every reader of the log. Never its name.
    await record({
      kind: "vault_audience_changed",
      buildingId: document.buildingId,
      subjectId: id,
      details: { from: { code: `vault_${document.audience}` }, to: { code: `vault_${to}` } },
    });
    await tx.vaultDocument.update({ where: { id }, data: { audience: to } });
    return true;
  });
  if (!changed) {
    return NextResponse.json({ error: "Document not found" }, { status: 404 });
  }

  return NextResponse.json({ id, audience: to });
}

/**
 * Deletes a document: a unit its own, a tenant-side admin one of the building's. The
 * document is hidden from everyone first, then its file is deleted from the store, then
 * its row. An admin's deletion is recorded; what a unit does with its own documents is not.
 */
export async function DELETE(_request: Request, { params }: Context) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const viewer = await vaultViewer(session);
  if (!vaultKeeper(viewer)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  if (!viewer.buildingId) {
    return NextResponse.json({ error: "Enter a building first" }, { status: 400 });
  }

  // Without the store the file could not be deleted, and a document must not be said to
  // be gone while its file stays.
  if (!vaultToken()) {
    return NextResponse.json({ error: VAULT_NOT_SET_UP }, { status: 503 });
  }

  const { id } = await params;
  const document = await prisma.vaultDocument.findFirst({
    where: { AND: [{ id }, keptVaultWhere(viewer)] },
    select: { id: true, pathname: true, buildingId: true, audience: true, storedAt: true },
  });
  if (!document) {
    return NextResponse.json({ error: "Document not found" }, { status: 404 });
  }

  const removedAt = new Date();
  if (session.type === "admin") {
    await audited(session, async (tx, record) => {
      // An upload that was never confirmed was never a document anyone was shown: dropping
      // it is not recorded. A document only the tenant rep could read is recorded without
      // saying so to the units, who were never told it was there.
      if (document.storedAt) {
        await record({
          kind: "vault_document_deleted",
          buildingId: document.buildingId,
          subjectId: id,
          restricted: document.audience === "reps",
          details: { audience: { code: `vault_${document.audience}` } },
        });
      }
      await tx.vaultDocument.update({ where: { id }, data: { removedAt } });
    });
  } else {
    await prisma.vaultDocument.update({ where: { id }, data: { removedAt } });
  }

  await removeDocuments([document]);

  return NextResponse.json({ ok: true });
}
