-- Phase B9: co-op and condo boards. Two new, empty tables (what each unit's vote weighs; the
-- figures a board types in) and one new column, "meetings"."closed", which is false for
-- every meeting there is. No existing row says anything new.

-- CreateEnum
CREATE TYPE "FigureKind" AS ENUM ('income', 'expense', 'reserve', 'assessment');

-- AlterTable
ALTER TABLE "meetings" ADD COLUMN     "closed" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "unit_weights" (
    "id" TEXT NOT NULL,
    "unit_id" TEXT NOT NULL,
    "shares" INTEGER,
    "percent" DECIMAL(7,4),

    CONSTRAINT "unit_weights_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "financial_figures" (
    "id" TEXT NOT NULL,
    "building_id" TEXT NOT NULL,
    "kind" "FigureKind" NOT NULL,
    "year" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "planned_cents" BIGINT,
    "actual_cents" BIGINT,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_by_role" TEXT NOT NULL,

    CONSTRAINT "financial_figures_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "unit_weights_unit_id_key" ON "unit_weights"("unit_id");

-- CreateIndex
CREATE INDEX "financial_figures_building_id_year_idx" ON "financial_figures"("building_id", "year");

-- AddForeignKey
ALTER TABLE "unit_weights" ADD CONSTRAINT "unit_weights_unit_id_fkey" FOREIGN KEY ("unit_id") REFERENCES "units"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "financial_figures" ADD CONSTRAINT "financial_figures_building_id_fkey" FOREIGN KEY ("building_id") REFERENCES "buildings"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Prisma has no syntax for what follows, so it exists only here (see the comments on the
-- models in schema.prisma).

-- Only a board holds a closed session: an association's meetings are for all its tenants.
ALTER TABLE "meetings" ADD CONSTRAINT "meetings_closed_is_a_boards" CHECK (NOT "closed" OR "mode" IN ('coop', 'condo'));

ALTER TABLE "unit_weights" ADD CONSTRAINT "unit_weights_shares" CHECK ("shares" BETWEEN 1 AND 10000000);
ALTER TABLE "unit_weights" ADD CONSTRAINT "unit_weights_percent" CHECK ("percent" > 0 AND "percent" <= 100);
ALTER TABLE "financial_figures" ADD CONSTRAINT "financial_figures_amounts" CHECK ("planned_cents" >= 0 AND "actual_cents" >= 0);

-- As in 20261222120000_associations, with one thing more that never changes: whether a
-- meeting is a closed session. Neither direction: opening one shows what its board was
-- promised nobody else would read, and closing one hides what the building has seen.
CREATE OR REPLACE FUNCTION "meetings_guard"() RETURNS trigger AS $$
DECLARE
  published boolean := EXISTS (SELECT 1 FROM "meeting_minutes" WHERE "meeting_id" = OLD."id");
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF published AND EXISTS (SELECT 1 FROM "buildings" WHERE "id" = OLD."building_id") THEN
      RAISE EXCEPTION 'a meeting whose minutes were published is a record: it cannot be deleted'
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    RETURN OLD;
  END IF;
  IF NEW."id" <> OLD."id" OR NEW."building_id" <> OLD."building_id" OR NEW."mode" <> OLD."mode" OR NEW."closed" <> OLD."closed" THEN
    RAISE EXCEPTION 'a meeting stays in the building and the mode it was called in, and open or closed as it was called'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF published AND (NEW."title" <> OLD."title" OR NEW."starts_at" <> OLD."starts_at" OR NEW."place" <> OLD."place"
                    OR NEW."agenda" <> OLD."agenda" OR NEW."called_by_role" <> OLD."called_by_role" OR NEW."created_at" <> OLD."created_at") THEN
    RAISE EXCEPTION 'a meeting whose minutes were published is a record: publish a correction instead'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- A motion is voted by every unit, so it belongs to no meeting that the units are not told of.
CREATE FUNCTION "motions_meeting_guard"() RETURNS trigger AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM "meetings" WHERE "id" = NEW."meeting_id" AND "closed") THEN
    RAISE EXCEPTION 'a motion cannot belong to a closed session' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "motions_never_of_a_closed_session"
  BEFORE INSERT OR UPDATE OF "meeting_id" ON "motions"
  FOR EACH ROW EXECUTE FUNCTION "motions_meeting_guard"();
