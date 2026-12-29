-- The audit log: what an admin did, when, and in which role. A new, empty table: this
-- migration reads and changes no existing row.
--
-- No foreign keys on purpose. An entry has to outlive the post, the comment, the unit, the
-- admin and the building it names, so nothing here may be removed or emptied by a cascade.

-- CreateTable
CREATE TABLE "audit_log" (
    "id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "building_id" TEXT,
    "kind" TEXT NOT NULL,
    "actor_role" TEXT NOT NULL,
    "actor_id" TEXT NOT NULL,
    "post_id" TEXT,
    "unit_id" TEXT,
    "subject_id" TEXT,
    "restricted" BOOLEAN NOT NULL DEFAULT false,
    "details" JSONB NOT NULL DEFAULT '{}',

    CONSTRAINT "audit_log_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "audit_log_building_id_created_at_idx" ON "audit_log"("building_id", "created_at");

-- Append-only. The application never updates or deletes an entry; this makes the database
-- refuse it as well, so a later mistake in the code is an error and not a lost record.
-- Prisma cannot express a trigger, so it exists only here (see the comment on the model in
-- schema.prisma).
--
-- What it does not stop: TRUNCATE, DROP, or disabling the trigger. Those belong to the role
-- that owns the database, which could remove any guard put here. The tests empty every
-- table with TRUNCATE between tests and rely on that.
CREATE FUNCTION "audit_log_refuse_change"() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'audit_log is append-only: % is refused', TG_OP
    USING ERRCODE = 'integrity_constraint_violation',
          HINT = 'An entry is never changed or removed. Record a new one instead.';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "audit_log_append_only"
  BEFORE UPDATE OR DELETE ON "audit_log"
  FOR EACH ROW EXECUTE FUNCTION "audit_log_refuse_change"();
