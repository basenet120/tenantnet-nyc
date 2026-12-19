import { NextResponse } from "next/server";
import { BlobNotFoundError, head } from "@vercel/blob";
import { getSession } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { callerKey, enforceRateLimitFor } from "@/lib/rate-limit";
import { VAULT_NOT_SET_UP, keptVaultWhere, removeDocuments, vaultKeeper, vaultToken, vaultViewer } from "@/lib/vault";

// Each call may ask the store about a file, and a browser calls once per upload.
const CONFIRM_RATE_LIMIT = { limit: 60, windowMs: 60 * 60 * 1000 };

/**
 * Confirms an upload: the server asks the store whether the file is there and how large it
 * is, and only then does the upload become a document that anyone is shown. A browser
 * saying it is done proves nothing, so nothing here is taken from the request but the id.
 */
export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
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

  const token = vaultToken();
  if (!token) {
    return NextResponse.json({ error: VAULT_NOT_SET_UP }, { status: 503 });
  }

  const limited = enforceRateLimitFor(callerKey(session), "vault-confirm", CONFIRM_RATE_LIMIT);
  if (limited) {
    return NextResponse.json(
      { error: "Too many requests. Please try again later." },
      { status: 429, headers: { "Retry-After": String(limited.retryAfterSeconds) } },
    );
  }

  const { id } = await params;
  // Only whoever keeps the document confirms it: its unit, or the building's admins.
  const document = await prisma.vaultDocument.findFirst({
    where: { AND: [{ id }, keptVaultWhere(viewer)] },
    select: { id: true, pathname: true, sizeBytes: true, storedAt: true },
  });
  if (!document) {
    return NextResponse.json({ error: "Document not found" }, { status: 404 });
  }
  if (document.storedAt) {
    return NextResponse.json({ id });
  }

  let stored;
  try {
    stored = await head(document.pathname, { token });
  } catch (error) {
    if (error instanceof BlobNotFoundError) {
      return NextResponse.json({ error: "The file has not arrived" }, { status: 409 });
    }
    console.error("[vault] The store could not be asked about an upload.");
    return NextResponse.json({ error: "The upload could not be confirmed. Please try again." }, { status: 502 });
  }

  // The store was told the largest size it may take. If it holds more all the same, the
  // file goes: the room it was given is the room it gets.
  if (stored.size > document.sizeBytes) {
    await prisma.vaultDocument.update({ where: { id }, data: { removedAt: new Date() } });
    await removeDocuments([document]);
    return NextResponse.json({ error: "The file is larger than the upload that was authorized" }, { status: 413 });
  }

  await prisma.vaultDocument.update({ where: { id }, data: { storedAt: new Date(), sizeBytes: stored.size } });
  return NextResponse.json({ id });
}
