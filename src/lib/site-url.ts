/**
 * The origin this site is served from, without a trailing slash. Absolute links are built
 * on it: the link previews in the root layout and the links in emails.
 * NEXT_PUBLIC_SITE_URL wins; otherwise the project's production domain on Vercel.
 */
export function getSiteUrl(): string {
  const url =
    process.env.NEXT_PUBLIC_SITE_URL ||
    (process.env.VERCEL_PROJECT_PRODUCTION_URL
      ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`
      : "https://tenantnet.nyc");
  return url.replace(/\/+$/, "");
}
