import { spawnSync } from "node:child_process";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@/generated/prisma/client";
import { testDatabaseUrl } from "./test-database";

/**
 * Runs once before the tests. Drops the test database and rebuilds it by applying every
 * migration in order, so the tests always run on exactly what the migrations produce.
 * Then fails if prisma/schema.prisma describes anything else.
 */
export default async function setup() {
  const url = testDatabaseUrl();
  try {
    await dropDatabase(url);
  } catch (cause) {
    throw new Error("Could not reach Postgres on this machine to rebuild the test database. Is it running?", { cause });
  }

  const deploy = prismaCli(["migrate", "deploy"], url);
  if (deploy.status !== 0) {
    throw new Error(`The migrations did not apply to an empty database.\n${deploy.stdout}${deploy.stderr}`);
  }

  // Exit code 2 means the two differ; the output lists how.
  const drift = prismaCli(
    ["migrate", "diff", "--from-config-datasource", "--to-schema", "prisma/schema.prisma", "--exit-code"],
    url,
  );
  if (drift.status === 2) {
    throw new Error(
      "prisma/schema.prisma and the migrations disagree. To match the schema, a database " +
        `built from the migrations would still need:\n${drift.stdout}\n` +
        "Add a migration for the change (npx prisma migrate dev --name <name>) or fix the one you wrote.",
    );
  }
  if (drift.status !== 0) {
    throw new Error(`Could not compare prisma/schema.prisma with the migrations.\n${drift.stdout}${drift.stderr}`);
  }
}

async function dropDatabase(url: string) {
  // The name is safe to quote: testDatabaseUrl() only returns names made of word characters.
  const maintenance = new URL(url);
  const name = maintenance.pathname.slice(1);
  maintenance.pathname = "/postgres";

  const client = new PrismaClient({ adapter: new PrismaPg({ connectionString: maintenance.toString() }) });
  try {
    await client.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
  } finally {
    await client.$disconnect();
  }
}

function prismaCli(args: string[], databaseUrl: string) {
  return spawnSync("node_modules/.bin/prisma", args, {
    env: { ...process.env, DATABASE_URL: databaseUrl },
    encoding: "utf8",
  });
}
