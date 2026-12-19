-- Reports sent from /send-report, kept from now on: the report itself, the threads a tenant
-- rep groups reports into, and each time a status was marked by hand. Three new, empty
-- tables: this migration reads and changes no existing row. Reports sent before it was
-- applied were never stored and do not appear.

-- CreateEnum
CREATE TYPE "ReportStatus" AS ENUM ('sent', 'opened', 'replied', 'resolved', 'unresolved');

-- CreateTable
CREATE TABLE "reports" (
    "id" TEXT NOT NULL,
    "building_id" TEXT NOT NULL,
    "unit_id" TEXT,
    "admin_id" TEXT,
    "sender_role" "AdminRole",
    "recipient" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "copy_to_sender" BOOLEAN NOT NULL DEFAULT false,
    "copy_to_tenant_rep" BOOLEAN NOT NULL DEFAULT false,
    "status" "ReportStatus" NOT NULL DEFAULT 'sent',
    "thread_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "reports_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "report_threads" (
    "id" TEXT NOT NULL,
    "building_id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "report_threads_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "report_status_changes" (
    "id" TEXT NOT NULL,
    "report_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "from" "ReportStatus" NOT NULL,
    "to" "ReportStatus" NOT NULL,
    "marked_by" TEXT NOT NULL,

    CONSTRAINT "report_status_changes_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "reports_building_id_created_at_idx" ON "reports"("building_id", "created_at");

-- CreateIndex
CREATE INDEX "report_status_changes_report_id_created_at_idx" ON "report_status_changes"("report_id", "created_at");

-- AddForeignKey
ALTER TABLE "reports" ADD CONSTRAINT "reports_building_id_fkey" FOREIGN KEY ("building_id") REFERENCES "buildings"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reports" ADD CONSTRAINT "reports_unit_id_fkey" FOREIGN KEY ("unit_id") REFERENCES "units"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reports" ADD CONSTRAINT "reports_admin_id_fkey" FOREIGN KEY ("admin_id") REFERENCES "admins"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reports" ADD CONSTRAINT "reports_thread_id_fkey" FOREIGN KEY ("thread_id") REFERENCES "report_threads"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "report_threads" ADD CONSTRAINT "report_threads_building_id_fkey" FOREIGN KEY ("building_id") REFERENCES "buildings"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "report_status_changes" ADD CONSTRAINT "report_status_changes_report_id_fkey" FOREIGN KEY ("report_id") REFERENCES "reports"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- A report is evidence of what was sent, to whom and when. The application never edits one;
-- this makes the database refuse it as well. The status and the thread are meant to change,
-- and unit_id and admin_id are set to NULL by their foreign keys if the sender's row is ever
-- removed, so only the columns below are guarded. Prisma cannot express a trigger, so it
-- exists only here (see the comment on the model in schema.prisma).
--
-- What it does not stop: DELETE (a building's reports go with the building, by the foreign
-- key), TRUNCATE (the tests empty every table with it), or the owner of the database
-- dropping the trigger.
CREATE FUNCTION "reports_refuse_edit"() RETURNS trigger AS $$
BEGIN
  IF NEW."recipient" IS DISTINCT FROM OLD."recipient"
     OR NEW."subject" IS DISTINCT FROM OLD."subject"
     OR NEW."message" IS DISTINCT FROM OLD."message"
     OR NEW."created_at" IS DISTINCT FROM OLD."created_at"
     OR NEW."building_id" IS DISTINCT FROM OLD."building_id" THEN
    RAISE EXCEPTION 'a sent report is kept as it was sent: its recipient, subject, message, time and building cannot be changed'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "reports_keep_what_was_sent"
  BEFORE UPDATE ON "reports"
  FOR EACH ROW EXECUTE FUNCTION "reports_refuse_edit"();

-- The history of a report is only ever added to. A row goes when its report goes (the
-- foreign key), and is never changed.
CREATE FUNCTION "report_history_refuse_update"() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION '% is only ever added to: UPDATE is refused', TG_TABLE_NAME
    USING ERRCODE = 'integrity_constraint_violation';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "report_status_changes_no_update"
  BEFORE UPDATE ON "report_status_changes"
  FOR EACH ROW EXECUTE FUNCTION "report_history_refuse_update"();
