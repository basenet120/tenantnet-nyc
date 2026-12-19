import { spawnSync } from "node:child_process";
import bcrypt from "bcryptjs";
import { describe, expect, it } from "vitest";
import { prisma } from "@/lib/db";

/**
 * Runs prisma/seed.ts the way `npx prisma db seed` does, against the test database. Both
 * variables are always given: the script also reads .env, which must not decide a test.
 */
function seed(env: { ADMIN_EMAIL: string; ADMIN_PASSWORD: string }) {
  return spawnSync("node_modules/.bin/tsx", ["prisma/seed.ts"], {
    env: { ...process.env, ...env },
    encoding: "utf8",
  });
}

describe("prisma/seed.ts", () => {
  // It used to fall back to a password that is written in this public repository.
  it("stops without ADMIN_PASSWORD and creates nothing", async () => {
    const run = seed({ ADMIN_EMAIL: "admin@example.test", ADMIN_PASSWORD: "" });

    expect(run.status).not.toBe(0);
    expect(run.stderr).toContain("ADMIN_PASSWORD");
    expect(await prisma.admin.count()).toBe(0);
    expect(await prisma.building.count()).toBe(0);
  });

  it("creates the admins with the password it is given and stores the address in lowercase", async () => {
    const first = seed({ ADMIN_EMAIL: " Admin@Example.TEST ", ADMIN_PASSWORD: "a-seeded-password" });

    expect(first.status, first.stderr).toBe(0);
    const admins = await prisma.admin.findMany({ orderBy: { role: "asc" } });
    expect(admins.map((admin) => [admin.role, admin.email])).toEqual([
      ["system_admin", "admin@example.test"],
      ["tenant_rep", "rep@tenantnet.nyc"],
    ]);
    for (const admin of admins) {
      expect(await bcrypt.compare("a-seeded-password", admin.passwordHash)).toBe(true);
      expect(await bcrypt.compare("changeme", admin.passwordHash)).toBe(false);
    }
    expect(await prisma.unit.count()).toBe(17);

    // Seeding again finds the same admin by the same address and leaves the password alone.
    const again = seed({ ADMIN_EMAIL: "ADMIN@example.test", ADMIN_PASSWORD: "another-password" });

    expect(again.status, again.stderr).toBe(0);
    expect(await prisma.admin.findMany({ orderBy: { role: "asc" } })).toEqual(admins);
  });
});
