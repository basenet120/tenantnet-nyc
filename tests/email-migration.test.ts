import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { scratchDatabaseBefore } from "./helpers/scratch-database";

// The migration that lowercases account emails, run on rows the way they were stored before it.
const MIGRATION = "20261219060000_lowercase_account_emails";
const BUILDING = "building-1";

let scratch: Awaited<ReturnType<typeof scratchDatabaseBefore>>;

beforeEach(async () => {
  scratch = await scratchDatabaseBefore(MIGRATION);
  await scratch.db.$executeRawUnsafe(
    `INSERT INTO buildings (id, name, address, borough, zip, floors, total_units, updated_at)
     VALUES ($1, 'Test Building', '1 Test Street', 'manhattan', '10027', 5, 10, now())`,
    BUILDING,
  );
});

afterEach(() => scratch.drop());

const addUnit = (id: string, email: string | null) =>
  scratch.db.$executeRawUnsafe(
    `INSERT INTO units (id, building_id, floor, letter, label, qr_token, email) VALUES ($1, $2, 1, 'A', $1, $1, $3)`,
    id,
    BUILDING,
    email,
  );

const addAdmin = (id: string, email: string) =>
  scratch.db.$executeRawUnsafe(
    `INSERT INTO admins (id, email, password_hash, role, building_id) VALUES ($1, $2, 'a-hash', 'tenant_rep', $3)`,
    id,
    email,
    BUILDING,
  );

const rows = <Row>(sql: string) => scratch.db.$queryRawUnsafe<Row[]>(sql);

const emails = async (table: "units" | "admins") =>
  Object.fromEntries((await rows<{ id: string; email: string | null }>(`SELECT id, email FROM ${table}`)).map((row) => [row.id, row.email]));

/** Every unit and admin row, and whether the index and the two checks exist. */
const everything = async () => ({
  units: await rows(`SELECT * FROM units ORDER BY id`),
  admins: await rows(`SELECT * FROM admins ORDER BY id`),
  added: await rows(
    `SELECT indexname AS name FROM pg_indexes WHERE indexname = 'units_email_key'
     UNION ALL SELECT conname FROM pg_constraint WHERE conname IN ('units_email_lowercase', 'admins_email_lowercase')`,
  ),
});

describe("lowercasing account emails", () => {
  it("lowercases unit and admin emails and touches nothing else", async () => {
    await addUnit("unit-capitals", "Maria.Lopez@Example.COM");
    await addUnit("unit-lowercase", "already@example.test");
    await addUnit("unit-unregistered", null);
    await addUnit("unit-unregistered-too", null);
    await addAdmin("admin-capitals", "Rep@Example.Test");
    // One address may belong to a unit and to an admin: that is not a collision.
    await addAdmin("admin-shares-with-unit", "ALREADY@example.test");
    const before = await everything();

    await scratch.migrate();

    expect(await emails("units")).toEqual({
      "unit-capitals": "maria.lopez@example.com",
      "unit-lowercase": "already@example.test",
      "unit-unregistered": null,
      "unit-unregistered-too": null,
    });
    expect(await emails("admins")).toEqual({
      "admin-capitals": "rep@example.test",
      "admin-shares-with-unit": "already@example.test",
    });
    const withoutEmail = (list: unknown[]) => (list as Record<string, unknown>[]).map((row) => ({ ...row, email: null }));
    const after = await everything();
    expect(withoutEmail(after.units)).toEqual(withoutEmail(before.units));
    expect(withoutEmail(after.admins)).toEqual(withoutEmail(before.admins));
  });

  it("then lets no two units share an address and stores no capitals", async () => {
    await addUnit("unit-1", "Tenant@Example.Test");
    await scratch.migrate();

    await expect(addUnit("unit-2", "tenant@example.test")).rejects.toThrow(/units_email_key|23505/);
    await expect(addUnit("unit-3", "Other@example.test")).rejects.toThrow(/units_email_lowercase|23514/);
    await expect(addAdmin("admin-1", "Rep@example.test")).rejects.toThrow(/admins_email_lowercase|23514/);
    await addUnit("unit-4", null);
    await addUnit("unit-5", null);
    expect(Object.keys(await emails("units")).sort()).toEqual(["unit-1", "unit-4", "unit-5"]);
  });

  it("stops when two units would share an address, names them, and changes nothing", async () => {
    await addUnit("unit-a", "Bob@Example.Test");
    await addUnit("unit-b", "bob@example.TEST");
    await addUnit("unit-c", "Carol@Example.Test");
    await addAdmin("admin-a", "Rep@Example.Test");
    const before = await everything();

    const failure = await scratch.migrate().then(
      () => null,
      (error: Error) => error.message,
    );

    expect(failure).toContain("Account emails were not changed");
    expect(failure).toContain("Units: (unit-a, unit-b). Admins: none.");
    // The message goes to a terminal and into _prisma_migrations: ids only, no addresses.
    expect(failure).not.toMatch(/@|bob/i);
    expect(await everything()).toEqual(before);
    expect(before.added).toEqual([]);
  });

  it("stops when two admins would share an address, names them, and changes nothing", async () => {
    await addAdmin("admin-a", "Rep@Example.Test");
    await addAdmin("admin-b", "rep@example.test");
    await addAdmin("admin-c", "Other@Example.Test");
    await addUnit("unit-a", "Tenant@Example.Test");
    const before = await everything();

    const failure = await scratch.migrate().then(
      () => null,
      (error: Error) => error.message,
    );

    expect(failure).toContain("Units: none. Admins: (admin-a, admin-b).");
    expect(failure).not.toMatch(/@/);
    expect(await everything()).toEqual(before);
  });

  it("applies once the colliding rows have been given their own addresses", async () => {
    await addUnit("unit-a", "Bob@Example.Test");
    await addUnit("unit-b", "bob@example.test");
    await expect(scratch.migrate()).rejects.toThrow("Account emails were not changed");

    await scratch.db.$executeRawUnsafe(`UPDATE units SET email = NULL WHERE id = 'unit-b'`);
    await scratch.migrate();

    expect(await emails("units")).toEqual({ "unit-a": "bob@example.test", "unit-b": null });
  });
});
