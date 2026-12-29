import { config as readEnvFile } from "dotenv";

// The tests rebuild their database from nothing and empty every table between tests,
// so the only database they may touch is one on this machine whose name ends in "_test".
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** Throws unless `url` is a database on this machine whose name ends in "_test". */
export function assertLocalTestDatabase(url: string): void {
  const { hostname, pathname, searchParams } = new URL(url);
  if (!LOCAL_HOSTS.has(hostname)) {
    throw new Error(
      `Refusing to run tests against "${hostname}": the test database must be on localhost. ` +
        "Set TEST_DATABASE_URL to a local Postgres database.",
    );
  }
  // Postgres drivers let a "host" query parameter override the host in the URL.
  if (searchParams.has("host") || searchParams.has("hostaddr")) {
    throw new Error('Refusing a test database URL with a "host" parameter: put the host in the URL itself.');
  }
  if (!/^\/\w+_test$/.test(pathname)) {
    throw new Error(`Refusing to run tests against database "${pathname.slice(1)}": its name must end in "_test".`);
  }
}

/**
 * TEST_DATABASE_URL if it is set. Otherwise DATABASE_URL with "_test" added to the
 * database name, so the tests never share a database with the running app.
 */
export function resolveTestDatabaseUrl(env: { TEST_DATABASE_URL?: string; DATABASE_URL?: string }): string {
  let url = env.TEST_DATABASE_URL;
  if (!url) {
    if (!env.DATABASE_URL) {
      throw new Error("Set DATABASE_URL or TEST_DATABASE_URL to a local Postgres database before running the tests.");
    }
    const derived = new URL(env.DATABASE_URL);
    derived.pathname += "_test";
    url = derived.toString();
  }
  assertLocalTestDatabase(url);
  return url;
}

/** Reads the two variables from the environment, then from the .env file. Nothing else in .env reaches the tests. */
export function testDatabaseUrl(): string {
  const file: Record<string, string> = {};
  readEnvFile({ processEnv: file, quiet: true });
  return resolveTestDatabaseUrl({
    TEST_DATABASE_URL: process.env.TEST_DATABASE_URL ?? file.TEST_DATABASE_URL,
    DATABASE_URL: process.env.DATABASE_URL ?? file.DATABASE_URL,
  });
}
