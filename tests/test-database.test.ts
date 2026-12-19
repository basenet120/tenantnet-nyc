import { describe, expect, it } from "vitest";
import { assertLocalTestDatabase, resolveTestDatabaseUrl } from "./setup/test-database";

describe("resolveTestDatabaseUrl", () => {
  it("adds _test to the app's database name", () => {
    expect(resolveTestDatabaseUrl({ DATABASE_URL: "postgresql://me@localhost:5432/tenantnet_dev" })).toBe(
      "postgresql://me@localhost:5432/tenantnet_dev_test",
    );
  });

  it("keeps the password and options of the app's URL", () => {
    expect(resolveTestDatabaseUrl({ DATABASE_URL: "postgresql://me:p%40ss@127.0.0.1/app?sslmode=disable" })).toBe(
      "postgresql://me:p%40ss@127.0.0.1/app_test?sslmode=disable",
    );
  });

  it("prefers TEST_DATABASE_URL and uses it as written", () => {
    expect(
      resolveTestDatabaseUrl({
        TEST_DATABASE_URL: "postgresql://ci@localhost/ci_test",
        DATABASE_URL: "postgresql://app@db.example.com/production",
      }),
    ).toBe("postgresql://ci@localhost/ci_test");
  });

  it("refuses to derive a test database on a remote host", () => {
    expect(() => resolveTestDatabaseUrl({ DATABASE_URL: "postgresql://app:secret@db.example.com:5432/railway" })).toThrow(
      /must be on localhost/,
    );
  });

  it("does not put the password in the error", () => {
    expect(() => resolveTestDatabaseUrl({ DATABASE_URL: "postgresql://app:secret@db.example.com:5432/railway" })).not.toThrow(
      /secret/,
    );
  });

  it("fails when neither variable is set", () => {
    expect(() => resolveTestDatabaseUrl({})).toThrow(/Set DATABASE_URL or TEST_DATABASE_URL/);
  });
});

describe("assertLocalTestDatabase", () => {
  it.each([
    "postgresql://me@localhost:5432/tenantnet_test",
    "postgresql://me@127.0.0.1/tenantnet_a1_test",
    "postgresql://me@[::1]:5432/tenantnet_test",
  ])("accepts %s", (url) => {
    expect(() => assertLocalTestDatabase(url)).not.toThrow();
  });

  it.each([
    ["a remote host", "postgresql://me@db.example.com/tenantnet_test", /must be on localhost/],
    ["a host that only starts with localhost", "postgresql://me@localhost.example.com/tenantnet_test", /must be on localhost/],
    ["no host", "postgresql:///tenantnet_test", /must be on localhost/],
    ["a host parameter", "postgresql://me@localhost/tenantnet_test?host=db.example.com", /"host" parameter/],
    ["a hostaddr parameter", "postgresql://me@localhost/tenantnet_test?hostaddr=203.0.113.9", /"host" parameter/],
    ["the app's own database", "postgresql://me@localhost/tenantnet_dev", /must end in "_test"/],
    ["a name that only contains _test", "postgresql://me@localhost/tenantnet_test_copy", /must end in "_test"/],
    ["a name with characters that need quoting", 'postgresql://me@localhost/a";drop_test', /must end in "_test"/],
  ])("refuses %s", (_case, url, message) => {
    expect(() => assertLocalTestDatabase(url)).toThrow(message);
  });
});
