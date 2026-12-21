import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { builtInRole, resolveRole } from "@/lib/permissions";
import { scratchDatabaseBefore } from "./helpers/scratch-database";

// The migration of phase B7, run on rows the way they were stored before it: admins with
// one of three fixed roles and at most one building, and everything that names an admin or
// a role. Every admin has to come out as the same account with the same role in the same
// building, or the migration has to stop having changed nothing.
const MIGRATION = "20261221120000_roles";

let scratch: Awaited<ReturnType<typeof scratchDatabaseBefore>>;

beforeEach(async () => {
  scratch = await scratchDatabaseBefore(MIGRATION);
});

afterEach(() => scratch.drop());

const run = (sql: string, ...values: unknown[]) => scratch.db.$executeRawUnsafe(sql, ...values);
const rows = <Row = Record<string, unknown>>(sql: string) => scratch.db.$queryRawUnsafe<Row[]>(sql);

type OldAdmin = { id: string; role: string; building: string | null; forward?: boolean; sections?: string[]; digest?: boolean; invitedBy?: string | null; createdAt?: string };

const addAdmin = ({ id, role, building, forward = false, sections = [], digest = false, invitedBy = null, createdAt = "2026-05-01 10:00:00" }: OldAdmin) =>
  run(
    `INSERT INTO admins (id, email, password_hash, role, building_id, name, invited_by, auto_forward_posts, auto_forward_sections, notify_digest, created_at)
     VALUES ($1, $1 || '@example.test', 'hash-of-' || $1, $2::"AdminRole", $3, 'Name of ' || $1, $4, $5, $6::jsonb, $7, $8::timestamp)`,
    id, role, building, invitedBy, forward, JSON.stringify(sections), digest, createdAt,
  );

/** Two buildings with rows of every kind that names an admin or a role, as stored before the migration. */
async function scene() {
  for (const building of ["building-1", "building-2"]) {
    await run(`INSERT INTO buildings (id, name, address, borough, zip, floors, total_units, updated_at) VALUES ($1, $1, $1 || ' Street', 'manhattan', '10027', 5, 10, now())`, building);
    await run(`INSERT INTO sections (id, building_id, name, slug) VALUES ($1 || '-section', $1, 'Repairs', 'repairs')`, building);
    await run(`INSERT INTO units (id, building_id, floor, letter, label, qr_token) VALUES ($1 || '-unit', $1, 1, 'A', '1A', $1 || '-code')`, building);
  }
  await addAdmin({ id: "system", role: "system_admin", building: null, createdAt: "2026-04-12 08:00:00" });
  // Switches a system admin could never use: it belongs to no building, and was sent nothing.
  await addAdmin({ id: "system-with-switches", role: "system_admin", building: null, forward: true, digest: true });
  await addAdmin({ id: "rep-1", role: "tenant_rep", building: "building-1", forward: true, sections: ["building-1-section"], digest: true, invitedBy: "system", createdAt: "2026-05-02 09:15:00" });
  await addAdmin({ id: "mgmt-1", role: "mgmt_rep", building: "building-1", forward: true, invitedBy: "rep-1", createdAt: "2026-06-03 11:45:30" });
  await addAdmin({ id: "second-rep-1", role: "tenant_rep", building: "building-1" });
  await addAdmin({ id: "rep-2", role: "tenant_rep", building: "building-2", digest: true });
  await addAdmin({ id: "mgmt-2", role: "mgmt_rep", building: "building-2" });

  await run(`INSERT INTO sessions (id, admin_id, building_id, token, expires_at) VALUES ('session-rep', 'rep-1', 'building-1', 'token-rep', now() + interval '1 day')`);
  await run(`INSERT INTO sessions (id, admin_id, building_id, token, expires_at) VALUES ('session-system', 'system', 'building-2', 'token-system', now() + interval '1 day')`);
  await run(`INSERT INTO sessions (id, unit_id, building_id, token, expires_at) VALUES ('session-unit', 'building-1-unit', 'building-1', 'token-unit', now() + interval '1 day')`);
  await run(`INSERT INTO password_reset_tokens (token_hash, admin_id, expires_at) VALUES ('reset-mgmt', 'mgmt-1', now() + interval '1 hour')`);

  const post = (id: string, author: string, building = "building-1") =>
    run(`INSERT INTO posts (id, building_id, section_id, unit_id, admin_id, title, body, updated_at) VALUES ($1, $3, $3 || '-section', $4, $2, $1 || ' title', $1 || ' body', now())`, id, author === "unit" ? null : author, building, author === "unit" ? `${building}-unit` : null);
  await post("post-by-unit", "unit");
  await post("post-by-rep", "rep-1");
  await post("post-by-system", "system", "building-2");
  for (const author of ["rep-1", "mgmt-1", "system"]) {
    await run(`INSERT INTO comments (id, post_id, admin_id, body) VALUES ('comment-by-' || $1, 'post-by-unit', $1, 'A comment')`, author);
  }

  const report = (id: string, sender: string | null, role: string | null) =>
    run(
      `INSERT INTO reports (id, building_id, unit_id, admin_id, sender_role, recipient, subject, message, created_at)
       VALUES ($1, 'building-1', $2, $3, $4::"AdminRole", 'landlord@example.test', $1 || ' subject', $1 || ' message', '2026-12-01 12:00:00')`,
      id, sender === null ? "building-1-unit" : null, sender, role,
    );
  await report("report-by-unit", null, null);
  await report("report-by-rep", "rep-1", "tenant_rep");
  await report("report-by-system", "system", "system_admin");
  // No route lets a management rep send one, but the column could hold the value.
  await report("report-by-mgmt", "mgmt-1", "mgmt_rep");
  for (const [id, by] of [["mark-1", "unit"], ["mark-2", "tenant_rep"], ["mark-3", "system_admin"]]) {
    await run(`INSERT INTO report_status_changes (id, report_id, "from", "to", marked_by) VALUES ($1, 'report-by-unit', 'sent', 'replied', $2)`, id, by);
  }
  for (const [id, role, actor] of [["entry-1", "tenant_rep", "rep-1"], ["entry-2", "system_admin", "system"], ["entry-3", "mgmt_rep", "mgmt-1"]]) {
    await run(`INSERT INTO audit_log (id, building_id, kind, actor_role, actor_id, details) VALUES ($1, 'building-1', 'role_granted', $2, $3, '{"role": {"code": "mgmt_rep"}}')`, id, role, actor);
  }
}

// Every table the migration does not reshape, row for row.
const UNTOUCHED = [
  "audit_log", "building_records", "building_signups", "buildings", "email_events", "images", "local_resources", "password_reset_tokens",
  "post_recipients", "report_links", "report_status_changes", "report_threads", "sections", "sessions", "skill_listings", "translations", "units", "vault_documents",
];
// A post and a comment gain the role their author wrote them in, and nothing else of them changes.
const SIGNED = ["posts", "comments"];
const unsigned = (row: Record<string, unknown>) => Object.fromEntries(Object.entries(row).filter(([column]) => column !== "author_role" && column !== "author_side"));

const untouched = async () =>
  Object.fromEntries([
    ...(await Promise.all(UNTOUCHED.map(async (table) => [table, await rows(`SELECT * FROM "${table}" ORDER BY 1`)]))),
    ...(await Promise.all(SIGNED.map(async (table) => [table, (await rows(`SELECT * FROM "${table}" ORDER BY 1`)).map(unsigned)]))),
  ]);

/** The reports with the sender's role read as text, which is how it is compared across the change of its type. */
const reports = () => rows(`SELECT "id", "building_id", "unit_id", "admin_id", "sender_role"::text AS "sender_role", "recipient", "subject", "message", "copy_to_sender", "copy_to_tenant_rep", "status"::text AS "status", "thread_id", "open_token_hash", "created_at" FROM "reports" ORDER BY "id"`);

const shape = async () => ({
  tables: (await rows<{ tablename: string }>(`SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename`)).map((row) => row.tablename),
  types: (await rows<{ typname: string }>(`SELECT typname FROM pg_type WHERE typname IN ('AdminRole', 'RoleSide') ORDER BY typname`)).map((row) => row.typname),
  adminColumns: (await rows<{ column_name: string }>(`SELECT column_name FROM information_schema.columns WHERE table_name = 'admins' ORDER BY column_name`)).map((row) => row.column_name),
  senderRole: (await rows<{ data_type: string }>(`SELECT data_type FROM information_schema.columns WHERE table_name = 'reports' AND column_name = 'sender_role'`))[0].data_type,
});

describe("the migration to roles made of permissions", () => {
  it("makes every admin the same account with the same role in the same building", async () => {
    await scene();
    const before = await rows(`SELECT id, email, password_hash, name, invited_by, created_at FROM admins ORDER BY id`);

    await scratch.migrate();

    // The account itself: nothing of it changed.
    expect(await rows(`SELECT id, email, password_hash, name, invited_by, created_at FROM admins ORDER BY id`)).toEqual(before);
    expect(await rows(`SELECT id FROM admins WHERE is_system_admin ORDER BY id`)).toEqual([{ id: "system" }, { id: "system-with-switches" }]);

    // One role a building for every other account: the built-in role it had, in the building it had it in.
    const memberships = await rows(
      `SELECT admin_id, building_id, built_in, role_id, auto_forward_posts, auto_forward_sections, notify_digest, created_at FROM admin_memberships ORDER BY admin_id`,
    );
    const membership = (admin_id: string, building_id: string, built_in: string, settings: object = {}, created_at = "2026-05-01T10:00:00.000Z") => ({
      admin_id, building_id, built_in, role_id: null, auto_forward_posts: false, auto_forward_sections: [], notify_digest: false, created_at: new Date(created_at), ...settings,
    });
    expect(memberships).toEqual([
      membership("mgmt-1", "building-1", "mgmt_rep", { auto_forward_posts: true }, "2026-06-03T11:45:30.000Z"),
      membership("mgmt-2", "building-2", "mgmt_rep"),
      membership("rep-1", "building-1", "tenant_rep", { auto_forward_posts: true, auto_forward_sections: ["building-1-section"], notify_digest: true }, "2026-05-02T09:15:00.000Z"),
      membership("rep-2", "building-2", "tenant_rep", { notify_digest: true }),
      membership("second-rep-1", "building-1", "tenant_rep"),
    ]);
    // No role is defined by the migration: the three there were are built in.
    expect(await rows(`SELECT * FROM roles`)).toEqual([]);
  });

  it("gives each migrated account, as the app reads it, exactly the role it had", async () => {
    await scene();
    const had = Object.fromEntries((await rows<{ id: string; role: string }>(`SELECT id, role::text AS role FROM admins WHERE role <> 'system_admin'`)).map((admin) => [admin.id, admin.role]));

    await scratch.migrate();

    // After the migration the scratch database has today's shape, so the generated client reads it.
    const memberships = await scratch.db.adminMembership.findMany({ select: { adminId: true, builtIn: true, role: true } });
    expect(memberships).toHaveLength(Object.keys(had).length);
    for (const membership of memberships) {
      expect(resolveRole(membership), membership.adminId).toEqual(builtInRole(had[membership.adminId] as "tenant_rep" | "mgmt_rep"));
    }
    const systemAdmins = await scratch.db.admin.findMany({ where: { isSystemAdmin: true }, select: { memberships: true } });
    expect(systemAdmins.map((admin) => admin.memberships)).toEqual([[], []]);
  });

  it("changes no other row: not a post, a comment, a session, a sent report, a mark on one or an entry of the audit log", async () => {
    await scene();
    const before = { untouched: await untouched(), reports: await reports() };

    await scratch.migrate();

    expect(await untouched()).toEqual(before.untouched);
    // The role a report was sent in is the same text, in a column that is now text.
    expect(await reports()).toEqual(before.reports);
    expect((await reports()).map((report) => report.sender_role)).toEqual(["mgmt_rep", "tenant_rep", "system_admin", null]);
  });

  it("signs every post and comment an admin wrote with the role that admin had, and no unit's", async () => {
    await scene();
    // A post whose author's row is gone: it had no role to show before, and gets none.
    await run(`INSERT INTO posts (id, building_id, section_id, title, body, updated_at) VALUES ('post-by-nobody', 'building-1', 'building-1-section', 'Orphan', 'Body', now())`);

    await scratch.migrate();

    const signed = async (table: string) =>
      Object.fromEntries((await rows<{ id: string; author_role: string | null; author_side: string | null }>(`SELECT id, author_role, author_side::text AS author_side FROM ${table}`)).map((row) => [row.id, [row.author_role, row.author_side]]));
    expect(await signed("posts")).toEqual({
      "post-by-unit": [null, null],
      "post-by-nobody": [null, null],
      "post-by-rep": ["tenant_rep", "tenant"],
      "post-by-system": ["system_admin", "tenant"],
    });
    expect(await signed("comments")).toEqual({
      "comment-by-rep-1": ["tenant_rep", "tenant"],
      "comment-by-mgmt-1": ["mgmt_rep", "management"],
      "comment-by-system": ["system_admin", "tenant"],
    });
  });

  it("replaces the fixed list of roles: the type is gone, and the columns that held a role and a building", async () => {
    await scene();
    const before = await shape();

    await scratch.migrate();

    const after = await shape();
    expect(before.types).toEqual(["AdminRole"]);
    expect(after.types).toEqual(["RoleSide"]);
    expect(after.senderRole).toBe("text");
    expect(after.adminColumns).toEqual(["created_at", "email", "id", "invited_by", "is_system_admin", "name", "password_hash"]);
    expect(after.tables.filter((table) => !before.tables.includes(table))).toEqual(["admin_memberships", "roles"]);
  });

  it("leaves a sent report, its marks and the audit log as hard to change as they were", async () => {
    await scene();
    await scratch.migrate();

    await expect(run(`UPDATE reports SET subject = 'Rewritten' WHERE id = 'report-by-rep'`)).rejects.toThrow(/kept as it was sent/);
    await expect(run(`UPDATE report_status_changes SET marked_by = 'unit'`)).rejects.toThrow(/only ever added to/);
    await expect(run(`UPDATE audit_log SET actor_role = 'mgmt_rep'`)).rejects.toThrow(/append-only/);
    await expect(run(`DELETE FROM audit_log`)).rejects.toThrow(/append-only/);
  });

  it("applies to a database that holds no admin at all", async () => {
    await scratch.migrate();

    expect(await rows(`SELECT * FROM admin_memberships`)).toEqual([]);
    expect((await shape()).types).toEqual(["RoleSide"]);
  });

  describe("on a row it cannot map", () => {
    const everything = async () => ({ shape: await shape(), admins: await rows(`SELECT *, role::text AS role FROM admins ORDER BY id`), untouched: await untouched(), reports: await reports() });

    it.each([
      ["a tenant rep whose building is gone", { id: "rep-of-nowhere", role: "tenant_rep", building: null }, /no building[\s\S]*rep-of-nowhere/],
      ["a management rep whose building is gone", { id: "mgmt-of-nowhere", role: "mgmt_rep", building: null }, /no building[\s\S]*mgmt-of-nowhere/],
      ["a system admin that belongs to a building", { id: "system-of-somewhere", role: "system_admin", building: "building-2" }, /[Ss]ystem admin[\s\S]*system-of-somewhere/],
    ])("stops for %s, having changed nothing", async (_, admin, message) => {
      await scene();
      await addAdmin(admin);
      const before = await everything();

      await expect(scratch.migrate()).rejects.toThrow(message);

      expect(await everything()).toEqual(before);
    });

    it("names the rows by id and never by address", async () => {
      await scene();
      await addAdmin({ id: "rep-of-nowhere", role: "tenant_rep", building: null });
      await addAdmin({ id: "system-of-somewhere", role: "system_admin", building: "building-1" });

      const refusal = await scratch.migrate().then(() => "", (error: Error) => error.message);

      expect(refusal).toContain("Admin accounts were not changed");
      expect(refusal).toContain("rep-of-nowhere");
      expect(refusal).toContain("system-of-somewhere");
      expect(refusal).not.toContain("example.test");
      // The accounts it could map are not named.
      expect(refusal).not.toContain("rep-1");
    });

    it("applies once the rows it named are put right", async () => {
      await scene();
      await addAdmin({ id: "rep-of-nowhere", role: "tenant_rep", building: null });
      await addAdmin({ id: "system-of-somewhere", role: "system_admin", building: "building-1" });
      await expect(scratch.migrate()).rejects.toThrow(/were not changed/);

      await run(`UPDATE admins SET building_id = 'building-2' WHERE id = 'rep-of-nowhere'`);
      await run(`UPDATE admins SET building_id = NULL WHERE id = 'system-of-somewhere'`);
      await scratch.migrate();

      expect(await rows(`SELECT building_id, built_in FROM admin_memberships WHERE admin_id = 'rep-of-nowhere'`)).toEqual([{ building_id: "building-2", built_in: "tenant_rep" }]);
      expect(await rows(`SELECT is_system_admin FROM admins WHERE id = 'system-of-somewhere'`)).toEqual([{ is_system_admin: true }]);
    });
  });
});
