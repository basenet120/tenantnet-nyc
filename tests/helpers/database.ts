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

export type Row = Record<string, unknown>;
export type RowChange = { table: string; change: "added" | "removed" | "changed"; row: Row };

/**
 * Every row of every table, keyed by table and id. Take one before a request and one after,
 * and `rowsChanged` says what the request did to the database, whatever tables there are.
 */
export async function everyRow(): Promise<Map<string, Row>> {
  const tables = await prisma.$queryRaw<{ tablename: string }[]>`
    SELECT tablename FROM pg_tables
    WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`;
  const rows = new Map<string, Row>();
  for (const { tablename } of tables) {
    for (const row of await prisma.$queryRawUnsafe<Row[]>(`SELECT * FROM "${tablename}"`)) {
      rows.set(`${tablename}/${row.id}`, row);
    }
  }
  return rows;
}

/** The rows added, removed or changed between two results of `everyRow`. */
export function rowsChanged(before: Map<string, Row>, after: Map<string, Row>): RowChange[] {
  const changes: RowChange[] = [];
  for (const [key, row] of after) {
    const was = before.get(key);
    if (!was) changes.push({ table: key.split("/")[0], change: "added", row });
    else if (JSON.stringify(was) !== JSON.stringify(row)) changes.push({ table: key.split("/")[0], change: "changed", row });
  }
  for (const [key, row] of before) {
    if (!after.has(key)) changes.push({ table: key.split("/")[0], change: "removed", row });
  }
  return changes;
}
