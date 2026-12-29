import { prisma } from "@/lib/db";

// For a test of a route that records what an admin did (src/lib/audit-log.ts). Such a route
// is tested for three things: the action leaves exactly the entries it should, a refused
// attempt leaves none (everyRow() and rowsChanged() in ./database), and the action is undone
// when its entry cannot be written. tests/audit-log.test.ts shows all three.

/** Every entry in the audit log, oldest first, without the two columns a test cannot predict. */
export const auditEntries = () => prisma.auditLogEntry.findMany({ orderBy: [{ createdAt: "asc" }], omit: { id: true, createdAt: true } });

/**
 * An entry as `auditEntries()` returns it: the columns a test names, and what an entry holds
 * in the others when nothing was recorded there. A test adds the building and the actor.
 *
 *   expect(await auditEntries()).toEqual([
 *     auditEntry({ kind: "section_created", buildingId, actorRole: "tenant_rep", actorId, details: { section: "Parking" } }),
 *   ]);
 */
export const auditEntry = (fields: Record<string, unknown>) => ({
  postId: null,
  unitId: null,
  subjectId: null,
  restricted: false,
  details: {},
  ...fields,
});

/**
 * Makes the database refuse every new entry, as it would if the table were broken, until
 * `acceptAuditEntries()` is called. A route asked to act meanwhile must throw and leave
 * every row as it was. Call the two from `beforeEach` and `afterEach`: the refusal is a
 * trigger, and it outlives the test that set it.
 */
export async function refuseAuditEntries() {
  await acceptAuditEntries();
  await prisma.$executeRawUnsafe(
    `CREATE FUNCTION "test_refuse_audit_entry"() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'the entry could not be written'; END; $$ LANGUAGE plpgsql`,
  );
  await prisma.$executeRawUnsafe(
    `CREATE TRIGGER "test_refuse_audit_entry" BEFORE INSERT ON "audit_log" FOR EACH ROW EXECUTE FUNCTION "test_refuse_audit_entry"()`,
  );
}

export async function acceptAuditEntries() {
  await prisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS "test_refuse_audit_entry" ON "audit_log"`);
  await prisma.$executeRawUnsafe(`DROP FUNCTION IF EXISTS "test_refuse_audit_entry"()`);
}
