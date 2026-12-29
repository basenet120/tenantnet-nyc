import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { scratchDatabaseBefore } from "./helpers/scratch-database";

// The two migrations of phases B5 and B6, each run on rows the way they were stored before it.
const LEVELS = "20261219181500_post_visibility_levels";
const TENANT_ONLY = "20261219181600_tenant_only_sections";

let scratch: Awaited<ReturnType<typeof scratchDatabaseBefore>>;

afterEach(() => scratch.drop());

const run = (sql: string, ...values: unknown[]) => scratch.db.$executeRawUnsafe(sql, ...values);
const rows = <Row>(sql: string) => scratch.db.$queryRawUnsafe<Row[]>(sql);

/** A building with a section, two units and a tenant rep, as every migration before these two stores them. */
async function building() {
  await run(
    `INSERT INTO buildings (id, name, address, borough, zip, floors, total_units, updated_at)
     VALUES ('building-1', 'Test Building', '1 Test Street', 'manhattan', '10027', 5, 10, now())`,
  );
  await run(`INSERT INTO sections (id, building_id, name, slug, description) VALUES ('section-1', 'building-1', 'Maintenance', 'maintenance', 'Leaks and repairs')`);
  await run(`INSERT INTO sections (id, building_id, name, slug, has_issue_tracking, sort_order) VALUES ('section-2', 'building-1', 'Organizing', 'organizing', true, 4)`);
  for (const unit of ["unit-1a", "unit-2b"]) {
    await run(`INSERT INTO units (id, building_id, floor, letter, label, qr_token) VALUES ($1, 'building-1', 1, 'A', $1, $1)`, unit);
  }
  await run(`INSERT INTO admins (id, email, password_hash, role, building_id) VALUES ('rep-1', 'rep@example.test', 'a-hash', 'tenant_rep', 'building-1')`);
}

describe("the migration to four levels of post visibility", () => {
  beforeEach(async () => {
    scratch = await scratchDatabaseBefore(LEVELS);
    await building();
  });

  /** A post as it was stored when a post was "public" or "private". `visibility` null leaves the column to its default. */
  const addPost = (id: string, visibility: string | null, author: { unit?: string; admin?: string } = { unit: "unit-1a" }) =>
    run(
      `INSERT INTO posts (id, building_id, section_id, unit_id, admin_id, title, body, is_pinned, status, visibility, created_at, updated_at)
       VALUES ($1, 'building-1', 'section-1', $2, $3, $1 || ' title', $1 || ' body', $1 LIKE 'pinned%', 'reported',
               coalesce($4::"PostVisibility", 'public'), '2026-11-02 09:30:00', '2026-11-03 10:00:00')`,
      id,
      author.unit ?? null,
      author.admin ?? null,
      visibility,
    );

  const visibilities = async () =>
    Object.fromEntries((await rows<{ id: string; visibility: string }>(`SELECT id, visibility::text AS visibility FROM posts`)).map((row) => [row.id, row.visibility]));

  const everything = async () => ({
    posts: await rows<Record<string, unknown>>(`SELECT *, visibility::text AS visibility FROM posts ORDER BY id`),
    comments: await rows(`SELECT * FROM comments ORDER BY id`),
    sections: await rows(`SELECT * FROM sections ORDER BY id`),
    levels: (await rows<{ level: string }>(`SELECT unnest(enum_range(NULL::"PostVisibility"))::text AS level`)).map((row) => row.level),
    tables: (await rows<{ tablename: string }>(`SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename`)).map((row) => row.tablename),
  });

  it("turns every private post into an admin-only one and every public post into a building one", async () => {
    await addPost("public-by-unit", "public");
    await addPost("private-by-unit", "private");
    await addPost("pinned-private-by-other-unit", "private", { unit: "unit-2b" });
    await addPost("private-by-admin", "private", { admin: "rep-1" });
    await addPost("public-by-admin", "public", { admin: "rep-1" });
    await addPost("public-by-default", null);
    await run(`INSERT INTO comments (id, post_id, unit_id, body) VALUES ('comment-1', 'private-by-unit', 'unit-1a', 'On the private post')`);

    await scratch.migrate();

    expect(await visibilities()).toEqual({
      "public-by-unit": "building",
      "private-by-unit": "admin_only",
      "pinned-private-by-other-unit": "admin_only",
      "private-by-admin": "admin_only",
      "public-by-admin": "building",
      "public-by-default": "building",
    });
  });

  it("changes nothing else about a post, its comments or its section", async () => {
    await addPost("public-by-unit", "public");
    await addPost("pinned-private", "private");
    await addPost("private-by-admin", "private", { admin: "rep-1" });
    await run(`INSERT INTO comments (id, post_id, unit_id, body) VALUES ('comment-1', 'pinned-private', 'unit-1a', 'On the private post')`);
    const before = await everything();

    await scratch.migrate();

    const withoutVisibility = (posts: Record<string, unknown>[]) => posts.map((post) => ({ ...post, visibility: null }));
    const after = await everything();
    expect(withoutVisibility(after.posts)).toEqual(withoutVisibility(before.posts));
    expect(after.posts).toHaveLength(3);
    expect(after.comments).toEqual(before.comments);
    expect(after.sections).toEqual(before.sections);
  });

  it("leaves four levels, the old two names gone, and a new post open to the building by default", async () => {
    await scratch.migrate();

    expect((await everything()).levels).toEqual(["building", "admin_only", "units", "draft"]);
    await addPostAfter("default-level", null);
    await addPostAfter("to-units", "units");
    await addPostAfter("a-draft", "draft");
    expect(await visibilities()).toEqual({ "default-level": "building", "to-units": "units", "a-draft": "draft" });
    await expect(addPostAfter("old-private", "private")).rejects.toThrow(/invalid input value for enum|22P02/);
    await expect(addPostAfter("old-public", "public")).rejects.toThrow(/invalid input value for enum|22P02/);
  });

  // After the migration "public" is no longer a value, so the column is left to its own default.
  const addPostAfter = (id: string, visibility: string | null) =>
    visibility === null
      ? run(`INSERT INTO posts (id, building_id, section_id, unit_id, title, body, updated_at) VALUES ($1, 'building-1', 'section-1', 'unit-1a', 'T', 'B', now())`, id)
      : run(
          `INSERT INTO posts (id, building_id, section_id, unit_id, title, body, visibility, updated_at) VALUES ($1, 'building-1', 'section-1', 'unit-1a', 'T', 'B', $2::"PostVisibility", now())`,
          id,
          visibility,
        );

  it("adds an empty table of named units, whose rows go with their post and with their unit", async () => {
    await addPost("public-by-unit", "public");
    await scratch.migrate();

    expect(await rows(`SELECT * FROM post_recipients`)).toEqual([]);
    await addPostAfter("to-units", "units");
    await run(`INSERT INTO post_recipients (id, post_id, unit_id) VALUES ('r1', 'to-units', 'unit-2b')`);
    // One row for a unit on a post, never two.
    await expect(run(`INSERT INTO post_recipients (id, post_id, unit_id) VALUES ('r2', 'to-units', 'unit-2b')`)).rejects.toThrow(/post_recipients_post_id_unit_id_key|23505/);
    await expect(run(`INSERT INTO post_recipients (id, post_id, unit_id) VALUES ('r3', 'to-units', 'no-such-unit')`)).rejects.toThrow(/post_recipients_unit_id_fkey|23503/);

    await run(`DELETE FROM posts WHERE id = 'to-units'`);

    expect(await rows(`SELECT * FROM post_recipients`)).toEqual([]);
  });

  it("happens completely or not at all: a statement that fails leaves every post as it was", async () => {
    await addPost("public-by-unit", "public");
    await addPost("private-by-unit", "private");
    // Something the migration does not expect: its last statements cannot run.
    await run(`CREATE TABLE "post_recipients" ("id" TEXT NOT NULL)`);
    const before = await everything();

    await expect(scratch.migrate()).rejects.toThrow(/post_recipients/);

    expect(await everything()).toEqual(before);
    expect(before.levels).toEqual(["public", "private"]);
    expect(await visibilities()).toEqual({ "public-by-unit": "public", "private-by-unit": "private" });
  });

  it("refuses to run a second time, and leaves what the first run did", async () => {
    await addPost("private-by-unit", "private");
    await scratch.migrate();
    const before = await everything();

    await expect(scratch.migrate()).rejects.toThrow(/public/);

    expect(await everything()).toEqual(before);
    expect(await visibilities()).toEqual({ "private-by-unit": "admin_only" });
  });
});

describe("the migration that lets a section be tenant-only", () => {
  beforeEach(async () => {
    scratch = await scratchDatabaseBefore(TENANT_ONLY);
    await building();
  });

  it("leaves every existing section open to management, and otherwise as it was", async () => {
    const before = await rows<Record<string, unknown>>(`SELECT * FROM sections ORDER BY id`);

    await scratch.migrate();

    const after = await rows<Record<string, unknown>>(`SELECT * FROM sections ORDER BY id`);
    expect(after).toEqual(before.map((section) => ({ ...section, tenant_only: false })));
    expect(after).toHaveLength(2);
  });

  it("makes a new section open to management unless it is said to be tenant-only", async () => {
    await scratch.migrate();

    await run(`INSERT INTO sections (id, building_id, name, slug) VALUES ('section-3', 'building-1', 'Safety', 'safety')`);
    await run(`INSERT INTO sections (id, building_id, name, slug, tenant_only) VALUES ('section-4', 'building-1', 'Strategy', 'strategy', true)`);

    expect(await rows(`SELECT id, tenant_only FROM sections WHERE id IN ('section-3', 'section-4') ORDER BY id`)).toEqual([
      { id: "section-3", tenant_only: false },
      { id: "section-4", tenant_only: true },
    ]);
  });
});
