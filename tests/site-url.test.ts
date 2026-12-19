import { describe, expect, it, vi } from "vitest";
import { getSiteUrl } from "@/lib/site-url";

describe("getSiteUrl", () => {
  it("is NEXT_PUBLIC_SITE_URL, without a trailing slash", () => {
    vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://staging.example.test/");
    vi.stubEnv("VERCEL_PROJECT_PRODUCTION_URL", "tenantnet.example.test");

    expect(getSiteUrl()).toBe("https://staging.example.test");
  });

  it("falls back to the project's production domain on Vercel", () => {
    vi.stubEnv("NEXT_PUBLIC_SITE_URL", "");
    vi.stubEnv("VERCEL_PROJECT_PRODUCTION_URL", "tenantnet.example.test");

    expect(getSiteUrl()).toBe("https://tenantnet.example.test");
  });

  it("falls back to tenantnet.nyc", () => {
    vi.stubEnv("NEXT_PUBLIC_SITE_URL", "");
    vi.stubEnv("VERCEL_PROJECT_PRODUCTION_URL", "");

    expect(getSiteUrl()).toBe("https://tenantnet.nyc");
  });
});
