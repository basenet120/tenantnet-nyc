import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@/generated/prisma/client";
import { assertLocalTestDatabase } from "../setup/test-database";

const MIGRATIONS = "prisma/migrations";

/** The migrations, in the order Prisma applies them. */
export function migrationNames(): string[] {
  return readdirSync(MIGRATIONS, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
}

export function migrationSql(name: string): string {
  return readFileSync(join(MIGRATIONS, name, "migration.sql"), "utf8");
}

/**
 * A second database beside the test database, built from the migrations that come before
 * `migration` and from nothing else. A test fills it with rows of that older shape and then
 * runs `migration` on them. Like the test database, it is on this machine and its name ends
 * in "_test".
 */
export async function scratchDatabaseBefore(migration: string) {
  const url = new URL(process.env.DATABASE_URL ?? "");
  assertLocalTestDatabase(url.toString());
  url.pathname = url.pathname.replace(/_test$/, "_migration_test");
  assertLocalTestDatabase(url.toString());

  // The name is safe to quote: assertLocalTestDatabase only accepts word characters.
  const name = url.pathname.slice(1);
  const maintenance = new URL(url);
  maintenance.pathname = "/postgres";
  const server = new PrismaClient({ adapter: new PrismaPg({ connectionString: maintenance.toString() }) });
  try {
    await server.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
    await server.$executeRawUnsafe(`CREATE DATABASE "${name}"`);
  } finally {
    await server.$disconnect();
  }

  // Only raw SQL goes through this client: the tables are older than the Prisma schema.
  const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: url.toString() }) });
  const earlier = migrationNames().filter((applied) => applied < migration);
  if (earlier.length === migrationNames().length) throw new Error(`No migration named ${migration}`);
  for (const applied of earlier) await db.$executeRawUnsafe(migrationSql(applied));

  return {
    db,
    /** Runs the migration file the way the migration tool does: as one batch. */
    migrate: () => db.$executeRawUnsafe(migrationSql(migration)),
    drop: async () => {
      await db.$disconnect();
      const again = new PrismaClient({ adapter: new PrismaPg({ connectionString: maintenance.toString() }) });
      try {
        await again.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
      } finally {
        await again.$disconnect();
      }
    },
  };
}
