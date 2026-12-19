import { prisma } from "@/lib/db";
import { assertLocalTestDatabase } from "../setup/test-database";

let tables: string | undefined;

/** Empties every table. Runs before every test. */
export async function resetDatabase() {
  if (!tables) {
    // Checked again here, where the data is destroyed, not only where the URL is chosen.
    assertLocalTestDatabase(process.env.DATABASE_URL ?? "");
    const rows = await prisma.$queryRaw<{ tablename: string }[]>`
      SELECT tablename FROM pg_tables
      WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`;
    tables = rows.map((row) => `"${row.tablename}"`).join(", ");
  }
  await prisma.$executeRawUnsafe(`TRUNCATE TABLE ${tables} RESTART IDENTITY CASCADE`);
}
