-- Open and click tracking for sent reports: the links wrapped in the recipient's copy of a
-- report, and each time that copy was opened or one of its links was followed. Two new,
-- empty tables and one new, empty column on "reports": no existing row is read or changed.
-- A report stored before this migration has no token and stays untracked.

-- CreateEnum
CREATE TYPE "EmailEventKind" AS ENUM ('open', 'click');

-- AlterTable
ALTER TABLE "reports" ADD COLUMN     "open_token_hash" TEXT;

-- CreateTable
CREATE TABLE "report_links" (
    "id" TEXT NOT NULL,
    "report_id" TEXT NOT NULL,
    "token_hash" TEXT NOT NULL,
    "url" TEXT NOT NULL,

    CONSTRAINT "report_links_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "email_events" (
    "id" TEXT NOT NULL,
    "report_id" TEXT NOT NULL,
    "kind" "EmailEventKind" NOT NULL,
    "link_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "region" TEXT,
    "agent_class" TEXT NOT NULL,

    CONSTRAINT "email_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "report_links_token_hash_key" ON "report_links"("token_hash");

-- CreateIndex
CREATE INDEX "email_events_report_id_created_at_idx" ON "email_events"("report_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "reports_open_token_hash_key" ON "reports"("open_token_hash");

-- AddForeignKey
ALTER TABLE "report_links" ADD CONSTRAINT "report_links_report_id_fkey" FOREIGN KEY ("report_id") REFERENCES "reports"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_events" ADD CONSTRAINT "email_events_report_id_fkey" FOREIGN KEY ("report_id") REFERENCES "reports"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_events" ADD CONSTRAINT "email_events_link_id_fkey" FOREIGN KEY ("link_id") REFERENCES "report_links"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Only ever added to, like the other history of a report (the function is in the migration
-- that created "reports"). No IP address and no user-agent text is stored in this table:
-- see recordEmailEvent() in src/lib/report-tracking.ts.
CREATE TRIGGER "email_events_no_update"
  BEFORE UPDATE ON "email_events"
  FOR EACH ROW EXECUTE FUNCTION "report_history_refuse_update"();
