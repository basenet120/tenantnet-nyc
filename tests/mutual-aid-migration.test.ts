import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { scratchDatabaseBefore } from "./helpers/scratch-database";

// The migration of phase B11, run on a building as it was stored before it.
const MUTUAL_AID = "20261220120000_mutual_aid";

let scratch: Awaited<ReturnType<typeof scratchDatabaseBefore>>;

const run = (sql: string) => scratch.db.$executeRawUnsafe(sql);
const rows = <Row = Record<string, unknown>>(sql: string) => scratch.db.$queryRawUnsafe<Row[]>(sql);

describe("the migration that adds mutual aid", () => {
  beforeEach(async () => {
    scratch = await scratchDatabaseBefore(MUTUAL_AID);
    await run(
      `INSERT INTO buildings (id, name, address, borough, zip, floors, total_units, updated_at)
       VALUES ('building-1', 'Test Building', '1 Test Street', 'manhattan', '10027', 5, 10, now())`,
    );
    // Every kind of section there was: tracking issues or not, tenant-only or not.
    await run(
      `INSERT INTO sections (id, building_id, name, slug, description, has_issue_tracking, tenant_only, sort_order) VALUES
         ('section-1', 'building-1', 'Maintenance', 'maintenance', 'Leaks and repairs', true, false, 1),
         ('section-2', 'building-1', 'Community', 'community', 'Lending and borrowing', false, false, 2),
         ('section-3', 'building-1', 'Organizing', 'organizing', '', true, true, 3),
         ('section-4', 'building-1', 'Neighbors', 'neighbors', '', false, true, 4)`,
    );
    await run(`INSERT INTO units (id, building_id, floor, letter, label, qr_token) VALUES ('unit-1a', 'building-1', 1, 'A', '1A', 'token-1a')`);
    await run(
      `INSERT INTO posts (id, building_id, section_id, unit_id, title, body, status, updated_at) VALUES
         ('post-1', 'building-1', 'section-1', 'unit-1a', 'Leak', 'Under the sink', 'reported', now()),
         ('post-2', 'building-1', 'section-4', 'unit-1a', 'Free boxes', 'In the lobby', NULL, now())`,
    );
  });

  afterEach(() => scratch.drop());

  it("leaves every section as it was, and none of them a mutual-aid section", async () => {
    const before = await rows(`SELECT * FROM sections ORDER BY id`);

    await scratch.migrate();

    const after = await rows(`SELECT * FROM sections ORDER BY id`);
    expect(after).toEqual(before.map((section) => ({ ...section, mutual_aid: false })));
  });

  it("changes no post, unit or building, and starts the directory and the list empty", async () => {
    const everything = async () => ({
      posts: await rows(`SELECT * FROM posts ORDER BY id`),
      units: await rows(`SELECT * FROM units ORDER BY id`),
      buildings: await rows(`SELECT * FROM buildings ORDER BY id`),
    });
    const before = await everything();

    await scratch.migrate();

    expect(await everything()).toEqual(before);
    expect(await rows(`SELECT * FROM skill_listings`)).toEqual([]);
    expect(await rows(`SELECT * FROM local_resources`)).toEqual([]);
  });

  it("lets a tenant-only section without issue tracking become a mutual-aid section afterwards, and no other", async () => {
    await scratch.migrate();

    await run(`UPDATE sections SET mutual_aid = true WHERE id = 'section-4'`);
    for (const section of ["section-1", "section-2", "section-3"]) {
      await expect(run(`UPDATE sections SET mutual_aid = true WHERE id = '${section}'`)).rejects.toThrow(/sections_mutual_aid_kind/);
    }

    expect((await rows<{ id: string }>(`SELECT id FROM sections WHERE mutual_aid ORDER BY id`)).map((section) => section.id)).toEqual(["section-4"]);
  });
});
