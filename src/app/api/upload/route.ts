import { NextResponse } from "next/server";
import { put } from "@vercel/blob";
import sharp from "sharp";
import { getSession } from "@/lib/auth";
import { IMAGE_LIMITS } from "@/lib/constants";
import { can } from "@/lib/permissions";
import { callerKey, enforceRateLimitFor } from "@/lib/rate-limit";
import { UPLOAD_PREFIX } from "@/lib/uploads";

// A post takes 5 images and a comment 3; this leaves room for several of each.
const UPLOAD_RATE_LIMIT = { limit: 30, windowMs: 10 * 60 * 1000 };

export async function POST(request: Request) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  // A photo goes on a post or a comment: an admin whose role writes neither stores none.
  if (session.type === "admin" && !can(session, "comment") && !can(session, "post")) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const limited = enforceRateLimitFor(callerKey(session), "upload", UPLOAD_RATE_LIMIT);
  if (limited) {
    return NextResponse.json(
      { error: "Too many uploads. Please try again later." },
      { status: 429, headers: { "Retry-After": String(limited.retryAfterSeconds) } },
    );
  }

  const formData = await request.formData().catch(() => null);
  const file = formData?.get("file");

  if (!(file instanceof File)) {
    return NextResponse.json({ error: "No file provided" }, { status: 400 });
  }

  if (!IMAGE_LIMITS.acceptedTypes.includes(file.type)) {
    return NextResponse.json(
      { error: "Invalid file type. Accepted: jpeg, png, webp" },
      { status: 400 },
    );
  }

  if (file.size > IMAGE_LIMITS.maxSizeBytes) {
    return NextResponse.json(
      { error: "File too large. Max size: 10MB" },
      { status: 400 },
    );
  }

  // Compress image with sharp: resize to max 1920px wide, convert to JPEG at 75% quality
  let compressed: Buffer;
  try {
    const buffer = Buffer.from(await file.arrayBuffer());
    compressed = await sharp(buffer)
      .resize(1920, 1920, { fit: "inside", withoutEnlargement: true })
      .jpeg({ quality: 75, mozjpeg: true })
      .toBuffer();
  } catch {
    return NextResponse.json(
      { error: "Failed to process image. The file may be corrupted." },
      { status: 422 },
    );
  }

  // The name is the uploader's: keep letters, digits, "_" and "-", so it cannot steer the path.
  const name = file.name.replace(/\.[^.]+$/, "").replace(/[^A-Za-z0-9_-]+/g, "-").slice(0, 60) || "image";

  // Every file in the store is public to whoever has its address, private posts' photos
  // included. The random suffix makes that address impossible to guess from the upload
  // time and the file's name.
  const blob = await put(`${UPLOAD_PREFIX}${Date.now()}-${name}.jpg`, compressed, {
    access: "public",
    contentType: "image/jpeg",
    addRandomSuffix: true,
  });

  return NextResponse.json({ url: blob.url });
}
