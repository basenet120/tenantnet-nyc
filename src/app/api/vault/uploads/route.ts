import { NextResponse } from "next/server";
import { generateClientTokenFromReadWriteToken } from "@vercel/blob/client";
import type { VaultAudience } from "@/generated/prisma/client";
import { afterResponse } from "@/lib/after-response";
import { getSession } from "@/lib/auth";
import { callerKey, enforceRateLimitFor } from "@/lib/rate-limit";
import { VAULT_NOT_SET_UP, clearAbandonedDocuments, reserveUpload, vaultKeeper, vaultToken, vaultViewer } from "@/lib/vault";
import { VAULT_AUDIENCES, VAULT_LIMITS, VAULT_TYPES } from "@/lib/vault-limits";

const UPLOAD_RATE_LIMIT = { limit: 30, windowMs: 60 * 60 * 1000 };

type UploadRequest = { title: string; contentType: string; sizeBytes: number; audience: VaultAudience | null };

/**
 * What the request asks to store, or why it cannot be. A unit's upload is its own and has
 * no audience, whatever the request says. A building's is for the tenant rep only unless
 * the request names another audience.
 */
function uploadRequest(body: unknown, keeper: "unit" | "building"): UploadRequest | { error: string } {
  if (body === null || typeof body !== "object" || Array.isArray(body)) return { error: "Invalid request" };
  const { title, contentType, size, audience = VAULT_AUDIENCES[0] } = body as Record<string, unknown>;

  const name = typeof title === "string" ? title.trim() : "";
  if (!name || name.length > VAULT_LIMITS.titleMax || name.includes("\u0000")) {
    return { error: `A document needs a name of at most ${VAULT_LIMITS.titleMax} characters` };
  }
  if (typeof contentType !== "string" || !Object.hasOwn(VAULT_TYPES, contentType)) {
    return { error: "This kind of file cannot be stored here" };
  }
  if (typeof size !== "number" || !Number.isInteger(size) || size <= 0 || size > VAULT_LIMITS.maxFileBytes) {
    return { error: "A file must be between 1 byte and 50 MB" };
  }
  if (keeper === "unit") return { title: name, contentType, sizeBytes: size, audience: null };
  if (!VAULT_AUDIENCES.includes(audience as VaultAudience)) return { error: "Invalid audience" };
  return { title: name, contentType, sizeBytes: size, audience: audience as VaultAudience };
}

/**
 * Authorizes one upload. The file does not pass through here: the browser sends it straight
 * to the private store, with a token that lets it put this one file, of this type and at
 * most this size, at the address chosen here, once, within a few minutes. Nobody is shown
 * the document until POST /api/vault/[id]/complete has seen the file in the store.
 */
export async function POST(request: Request) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const viewer = await vaultViewer(session);
  const keeper = vaultKeeper(viewer);
  // A management rep reads what is shared with it and stores nothing.
  if (!keeper) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  if (!viewer.buildingId) {
    return NextResponse.json({ error: "Enter a building first" }, { status: 400 });
  }

  const token = vaultToken();
  if (!token) {
    return NextResponse.json({ error: VAULT_NOT_SET_UP }, { status: 503 });
  }

  const limited = enforceRateLimitFor(callerKey(session), "vault-upload", UPLOAD_RATE_LIMIT);
  if (limited) {
    return NextResponse.json(
      { error: "Too many uploads. Please try again later." },
      { status: 429, headers: { "Retry-After": String(limited.retryAfterSeconds) } },
    );
  }

  const file = uploadRequest(await request.json().catch(() => null), keeper);
  if ("error" in file) {
    return NextResponse.json({ error: file.error }, { status: 400 });
  }

  const document = await reserveUpload(viewer, file);
  if (!document) {
    return NextResponse.json({ error: "There is no room left for this file. Delete a document to make room." }, { status: 413 });
  }

  const clientToken = await generateClientTokenFromReadWriteToken({
    token,
    pathname: document.pathname,
    maximumSizeInBytes: document.sizeBytes,
    allowedContentTypes: [document.contentType],
    validUntil: Date.now() + VAULT_LIMITS.uploadMinutes * 60 * 1000,
    addRandomSuffix: false,
    // The file confirmed later is the file that stays: the token cannot replace it.
    allowOverwrite: false,
    // The shortest the store's own cache accepts, in seconds.
    cacheControlMaxAge: 60,
  });

  await afterResponse(clearAbandonedDocuments);

  return NextResponse.json({ id: document.id, pathname: document.pathname, clientToken }, { status: 201 });
}
