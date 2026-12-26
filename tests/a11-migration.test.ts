import { createHash } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { sessionTokenHash } from "@/lib/auth";
import { scratchDatabaseBefore } from "./helpers/scratch-database";

// The two migrations of phase A11, each run on rows the way they were stored before it.
const HASH_TOKENS = "20261225120000_hash_session_tokens";
const POSTS_INDEX = "20261225130000_posts_building_index";

let scratch: Awaited<ReturnType<typeof scratchDatabaseBefore>>;

afterEach(() => scratch.drop());

const run = (sql: string, ...values: unknown[]) => scratch.db.$executeRawUnsafe(sql, ...values);
const rows = <Row = Record<string, unknown>>(sql: string) => scratch.db.$queryRawUnsafe<Row[]>(sql);
const indexes = async (table: string) =>
  (await rows<{ indexname: string }>(`SELECT indexname FROM pg_indexes WHERE tablename = '${table}' ORDER BY indexname`)).map((row) => row.indexname);

async function aBuildingWithAccounts() {
  await run(
    `INSERT INTO buildings (id, name, address, borough, zip, floors, total_units, updated_at)
     VALUES ('building-1', 'Test Building', '1 Test Street', 'manhattan', '10027', 5, 10, now())`,
  );
  await run(`INSERT INTO units (id, building_id, floor, letter, label, qr_token, is_registered) VALUES ('unit-1', 'building-1', 1, 'A', '1A', 'door-code', true)`);
  await run(`INSERT INTO admins (id, email, password_hash) VALUES ('admin-1', 'rep@example.test', 'a-hash')`);
  await run(`INSERT INTO admins (id, email, password_hash, is_system_admin) VALUES ('system', 'system@example.test', 'a-hash', true)`);
}

describe("hashing the session tokens", () => {
  // The first two are tokens as the app makes them: 32 random bytes in hex.
  const SESSIONS = [
    { id: "session-unit", unit: "unit-1", admin: null, building: "building-1", token: "3f".repeat(32), expires: "now() + interval '20 days'" },
    { id: "session-rep", unit: null, admin: "admin-1", building: "building-1", token: "a90c".repeat(16), expires: "now() + interval '1 day'" },
    { id: "session-system", unit: null, admin: "system", building: null, token: "by hand: not hex, and not ASCII either (ü)", expires: "now() + interval '1 day'" },
    { id: "session-expired", unit: "unit-1", admin: null, building: "building-1", token: "00".repeat(32), expires: "now() - interval '1 day'" },
  ];

  const withSessions = async () => {
    scratch = await scratchDatabaseBefore(HASH_TOKENS);
    await aBuildingWithAccounts();
    for (const s of SESSIONS) {
      await run(`INSERT INTO sessions (id, unit_id, admin_id, building_id, token, expires_at) VALUES ($1, $2, $3, $4, $5, ${s.expires})`, s.id, s.unit, s.admin, s.building, s.token);
    }
  };

  it("keeps every session, with the hash the app looks a cookie up by, and changes nothing else", async () => {
    await withSessions();
    const before = await rows(`SELECT * FROM sessions ORDER BY id`);

    await scratch.migrate();

    const after = await rows(`SELECT * FROM sessions ORDER BY id`);
    expect(after).toEqual(before.map(({ token, ...rest }) => ({ ...rest, token_hash: sessionTokenHash(token as string) })));
    // Written out once without the app's function: SHA-256 of the token's UTF-8, in hex.
    expect(after.map((row) => row.token_hash).sort()).toEqual(SESSIONS.map((s) => createHash("sha256").update(s.token, "utf8").digest("hex")).sort());
  });

  it("leaves no token in the table, under any name", async () => {
    await withSessions();

    await scratch.migrate();

    const kept = (await rows(`SELECT * FROM sessions`)).flatMap((row) => Object.values(row));
    for (const { token } of SESSIONS) expect(kept).not.toContain(token);
    expect(await indexes("sessions")).toEqual(["sessions_pkey", "sessions_token_hash_key"]);
  });

  it("still refuses a second session with the same token", async () => {
    await withSessions();
    await scratch.migrate();

    const again = run(`INSERT INTO sessions (id, token_hash, expires_at) VALUES ('again', $1, now())`, sessionTokenHash(SESSIONS[0].token));

    await expect(again).rejects.toThrow(/sessions_token_hash_key|Unique constraint|23505/);
  });

  it("applies to a table with no sessions", async () => {
    scratch = await scratchDatabaseBefore(HASH_TOKENS);

    await scratch.migrate();

    expect(await rows(`SELECT * FROM sessions`)).toEqual([]);
    expect(await indexes("sessions")).toEqual(["sessions_pkey", "sessions_token_hash_key"]);
  });
});

describe("the index on a post's building", () => {
  it("is added, and no post is changed", async () => {
    scratch = await scratchDatabaseBefore(POSTS_INDEX);
    await aBuildingWithAccounts();
    await run(`INSERT INTO sections (id, building_id, name, slug, sort_order) VALUES ('section-1', 'building-1', 'General', 'general', 1)`);
    for (const id of ["post-1", "post-2"]) {
      await run(`INSERT INTO posts (id, building_id, section_id, unit_id, title, body, updated_at) VALUES ($1, 'building-1', 'section-1', 'unit-1', 'A title', 'A body', now())`, id);
    }
    const before = await rows(`SELECT * FROM posts ORDER BY id`);
    expect(await indexes("posts")).not.toContain("posts_building_id_idx");

    await scratch.migrate();

    expect(await rows(`SELECT * FROM posts ORDER BY id`)).toEqual(before);
    expect(await indexes("posts")).toContain("posts_building_id_idx");
  });

  it("applies to a table with no posts", async () => {
    scratch = await scratchDatabaseBefore(POSTS_INDEX);

    await scratch.migrate();

    expect(await indexes("posts")).toContain("posts_building_id_idx");
  });
});
