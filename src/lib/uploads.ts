/** Where the upload route puts files in the Blob store. */
export const UPLOAD_PREFIX = "uploads/";

// The upload route's own URLs are about 150 characters long.
const MAX_URL_LENGTH = 2048;

/**
 * The public host of this project's Blob store, worked out from the token the way
 * @vercel/blob does: vercel_blob_rw_<storeId>_<secret> is served from
 * <storeId>.public.blob.vercel-storage.com. Null without a token: nothing can have been
 * uploaded then, so no image URL is ours.
 */
export function blobStoreHost(): string | null {
  const storeId = process.env.BLOB_READ_WRITE_TOKEN?.split("_")[3];
  return storeId ? `${storeId.toLowerCase()}.public.blob.vercel-storage.com` : null;
}

/**
 * The URL as it is to be stored, or null unless it is the https URL of a file under uploads/
 * in this project's Blob store. Images are shown with a plain <img>, so any other address
 * would tell whoever posted it the IP address of everyone who opens the post.
 */
export function uploadedImageUrl(value: unknown): string | null {
  const host = blobStoreHost();
  if (!host || typeof value !== "string" || value.length > MAX_URL_LENGTH || !URL.canParse(value)) return null;
  const url = new URL(value);
  const ours =
    url.protocol === "https:" &&
    url.host === host && // no other port either
    !url.username &&
    !url.password &&
    !url.search &&
    !url.hash &&
    url.pathname.startsWith(`/${UPLOAD_PREFIX}`);
  return ours ? url.href : null;
}

/**
 * The `imageUrls` of a new post or comment, as they are to be stored. An error unless it is
 * a list of at most `max` uploads of ours; no list at all means no images.
 */
export function checkImageUrls(
  value: unknown,
  max: number,
  what: "post" | "comment",
): { urls: string[]; error?: undefined } | { error: string } {
  if (value === undefined || value === null) return { urls: [] };
  if (!Array.isArray(value)) return { error: "imageUrls must be a list" };
  if (value.length > max) return { error: `Maximum ${max} images per ${what}` };
  const urls = value.map(uploadedImageUrl);
  if (!urls.every((url) => url !== null)) return { error: "Images must be uploaded through this site" };
  return { urls };
}
