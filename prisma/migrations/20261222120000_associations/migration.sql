-- Phase B8: tenant associations. A building's mode and voting rules, meetings with agendas
-- and minutes, motions and votes, offices and committees. Ten new, empty tables: no
-- existing row is read or changed, and no existing table gets a column. A building without
-- a row in "building_governance" has no mode, which is every building when this is applied:
-- nothing of the feature shows until a system admin turns it on.

-- CreateEnum
CREATE TYPE "GovernanceMode" AS ENUM ('none', 'association', 'coop', 'condo');

-- CreateEnum
CREATE TYPE "MajorityRule" AS ENUM ('more_than_half', 'two_thirds', 'three_quarters');

-- CreateEnum
CREATE TYPE "MotionStatus" AS ENUM ('draft', 'open', 'closed');

-- CreateEnum
CREATE TYPE "MotionOutcome" AS ENUM ('passed', 'failed', 'no_quorum');

-- CreateEnum
CREATE TYPE "VoteChoice" AS ENUM ('yes', 'no', 'abstain');

-- CreateEnum
CREATE TYPE "Office" AS ENUM ('president', 'vice_president', 'secretary', 'treasurer');

-- CreateTable
CREATE TABLE "building_governance" (
    "id" TEXT NOT NULL,
    "building_id" TEXT NOT NULL,
    "mode" "GovernanceMode" NOT NULL DEFAULT 'none',
    "quorum_percent" INTEGER NOT NULL DEFAULT 50,
    "majority_rule" "MajorityRule" NOT NULL DEFAULT 'more_than_half',

    CONSTRAINT "building_governance_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "meetings" (
    "id" TEXT NOT NULL,
    "building_id" TEXT NOT NULL,
    "mode" "GovernanceMode" NOT NULL,
    "title" TEXT NOT NULL,
    "starts_at" TIMESTAMP(3) NOT NULL,
    "place" TEXT NOT NULL DEFAULT '',
    "agenda" TEXT NOT NULL DEFAULT '',
    "minutes_draft" TEXT NOT NULL DEFAULT '',
    "called_by_role" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "meetings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "meeting_minutes" (
    "id" TEXT NOT NULL,
    "meeting_id" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "published_by_role" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "meeting_minutes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "motions" (
    "id" TEXT NOT NULL,
    "building_id" TEXT NOT NULL,
    "mode" "GovernanceMode" NOT NULL,
    "meeting_id" TEXT,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL DEFAULT '',
    "anonymous" BOOLEAN NOT NULL DEFAULT false,
    "status" "MotionStatus" NOT NULL DEFAULT 'draft',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "opened_at" TIMESTAMP(3),
    "opened_by_role" TEXT,
    "quorum_percent" INTEGER,
    "majority_rule" "MajorityRule",
    "eligible_units" INTEGER,
    "eligible_weight" DECIMAL(16,4),
    "closed_at" TIMESTAMP(3),
    "closed_by_role" TEXT,
    "outcome" "MotionOutcome",
    "yes_units" INTEGER,
    "no_units" INTEGER,
    "abstain_units" INTEGER,
    "yes_weight" DECIMAL(16,4),
    "no_weight" DECIMAL(16,4),
    "abstain_weight" DECIMAL(16,4),

    CONSTRAINT "motions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "motion_seats" (
    "id" TEXT NOT NULL,
    "motion_id" TEXT NOT NULL,
    "unit_id" TEXT NOT NULL,
    "unit_label" TEXT NOT NULL,
    "account_since" TIMESTAMP(3) NOT NULL,
    "weight" DECIMAL(12,4) NOT NULL,

    CONSTRAINT "motion_seats_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "motion_votes" (
    "id" TEXT NOT NULL,
    "seat_id" TEXT NOT NULL,
    "choice" "VoteChoice",

    CONSTRAINT "motion_votes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "motion_tallies" (
    "id" TEXT NOT NULL,
    "motion_id" TEXT NOT NULL,
    "yes" INTEGER NOT NULL DEFAULT 0,
    "no" INTEGER NOT NULL DEFAULT 0,
    "abstain" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "motion_tallies_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "office_holders" (
    "id" TEXT NOT NULL,
    "building_id" TEXT NOT NULL,
    "office" "Office" NOT NULL,
    "unit_id" TEXT NOT NULL,
    "owner_since" TIMESTAMP(3) NOT NULL,
    "elected_on" DATE NOT NULL,

    CONSTRAINT "office_holders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "committees" (
    "id" TEXT NOT NULL,
    "building_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,

    CONSTRAINT "committees_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "committee_seats" (
    "id" TEXT NOT NULL,
    "committee_id" TEXT NOT NULL,
    "unit_id" TEXT NOT NULL,
    "owner_since" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "committee_seats_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "building_governance_building_id_key" ON "building_governance"("building_id");

-- CreateIndex
CREATE INDEX "meetings_building_id_starts_at_idx" ON "meetings"("building_id", "starts_at");

-- CreateIndex
CREATE INDEX "meeting_minutes_meeting_id_created_at_idx" ON "meeting_minutes"("meeting_id", "created_at");

-- CreateIndex
CREATE INDEX "motions_building_id_status_idx" ON "motions"("building_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "motion_seats_motion_id_unit_id_key" ON "motion_seats"("motion_id", "unit_id");

-- CreateIndex
CREATE UNIQUE INDEX "motion_votes_seat_id_key" ON "motion_votes"("seat_id");

-- CreateIndex
CREATE UNIQUE INDEX "motion_tallies_motion_id_key" ON "motion_tallies"("motion_id");

-- CreateIndex
CREATE UNIQUE INDEX "office_holders_building_id_office_key" ON "office_holders"("building_id", "office");

-- CreateIndex
CREATE UNIQUE INDEX "committees_building_id_name_key" ON "committees"("building_id", "name");

-- CreateIndex
CREATE UNIQUE INDEX "committee_seats_committee_id_unit_id_key" ON "committee_seats"("committee_id", "unit_id");

-- AddForeignKey
ALTER TABLE "building_governance" ADD CONSTRAINT "building_governance_building_id_fkey" FOREIGN KEY ("building_id") REFERENCES "buildings"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "meetings" ADD CONSTRAINT "meetings_building_id_fkey" FOREIGN KEY ("building_id") REFERENCES "buildings"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "meeting_minutes" ADD CONSTRAINT "meeting_minutes_meeting_id_fkey" FOREIGN KEY ("meeting_id") REFERENCES "meetings"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "motions" ADD CONSTRAINT "motions_building_id_fkey" FOREIGN KEY ("building_id") REFERENCES "buildings"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "motions" ADD CONSTRAINT "motions_meeting_id_fkey" FOREIGN KEY ("meeting_id") REFERENCES "meetings"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "motion_seats" ADD CONSTRAINT "motion_seats_motion_id_fkey" FOREIGN KEY ("motion_id") REFERENCES "motions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "motion_votes" ADD CONSTRAINT "motion_votes_seat_id_fkey" FOREIGN KEY ("seat_id") REFERENCES "motion_seats"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "motion_tallies" ADD CONSTRAINT "motion_tallies_motion_id_fkey" FOREIGN KEY ("motion_id") REFERENCES "motions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "office_holders" ADD CONSTRAINT "office_holders_building_id_fkey" FOREIGN KEY ("building_id") REFERENCES "buildings"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "office_holders" ADD CONSTRAINT "office_holders_unit_id_fkey" FOREIGN KEY ("unit_id") REFERENCES "units"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "committees" ADD CONSTRAINT "committees_building_id_fkey" FOREIGN KEY ("building_id") REFERENCES "buildings"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "committee_seats" ADD CONSTRAINT "committee_seats_committee_id_fkey" FOREIGN KEY ("committee_id") REFERENCES "committees"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "committee_seats" ADD CONSTRAINT "committee_seats_unit_id_fkey" FOREIGN KEY ("unit_id") REFERENCES "units"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Prisma has no syntax for what follows, so it exists only here (see the comments on the
-- models in schema.prisma).

ALTER TABLE "building_governance" ADD CONSTRAINT "building_governance_quorum" CHECK ("quorum_percent" BETWEEN 10 AND 100);

-- What the triggers below do not stop: a building that is deleted takes its rows with it
-- (each DELETE rule looks whether the parent row is still there), TRUNCATE (the tests empty
-- every table with it), and the owner of the database dropping the triggers.

-- A meeting stays in the building and the mode it was called in. Once minutes of it are
-- published, what it says stays as well; only the draft of a correction may change.
CREATE FUNCTION "meetings_guard"() RETURNS trigger AS $$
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
  IF NEW."id" <> OLD."id" OR NEW."building_id" <> OLD."building_id" OR NEW."mode" <> OLD."mode" THEN
    RAISE EXCEPTION 'a meeting stays in the building and the mode it was called in'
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

CREATE TRIGGER "meetings_keep_what_was_published"
  BEFORE UPDATE OR DELETE ON "meetings"
  FOR EACH ROW EXECUTE FUNCTION "meetings_guard"();

-- Published minutes are only ever added to.
CREATE FUNCTION "meeting_minutes_guard"() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' AND NOT EXISTS (SELECT 1 FROM "meetings" WHERE "id" = OLD."meeting_id") THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'published minutes are only ever added to: publish a correction instead'
    USING ERRCODE = 'integrity_constraint_violation';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "meeting_minutes_append_only"
  BEFORE UPDATE OR DELETE ON "meeting_minutes"
  FOR EACH ROW EXECUTE FUNCTION "meeting_minutes_guard"();

-- A motion goes from draft to open to closed and never back. Opening fixes what it says,
-- its type, its rules and how many may vote; closing fixes everything.
CREATE FUNCTION "motions_guard"() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD."status" <> 'draft' AND EXISTS (SELECT 1 FROM "buildings" WHERE "id" = OLD."building_id") THEN
      RAISE EXCEPTION 'a motion that was opened is a record: it cannot be deleted'
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    RETURN OLD;
  END IF;
  IF OLD."status" = 'closed' THEN
    RAISE EXCEPTION 'a closed motion is a record: nothing about it can be changed'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW."id" <> OLD."id" OR NEW."building_id" <> OLD."building_id"
     OR (OLD."status" = 'draft' AND NEW."status" = 'closed') OR (OLD."status" = 'open' AND NEW."status" = 'draft') THEN
    RAISE EXCEPTION 'a motion goes from draft to open to closed, in its own building'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF OLD."status" = 'open' AND
     (NEW."mode", NEW."meeting_id", NEW."title", NEW."body", NEW."anonymous", NEW."created_at", NEW."opened_at", NEW."opened_by_role",
      NEW."quorum_percent", NEW."majority_rule", NEW."eligible_units", NEW."eligible_weight")
     IS DISTINCT FROM
     (OLD."mode", OLD."meeting_id", OLD."title", OLD."body", OLD."anonymous", OLD."created_at", OLD."opened_at", OLD."opened_by_role",
      OLD."quorum_percent", OLD."majority_rule", OLD."eligible_units", OLD."eligible_weight") THEN
    RAISE EXCEPTION 'a motion that is open for voting cannot be changed, only closed'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "motions_keep_what_was_voted"
  BEFORE UPDATE OR DELETE ON "motions"
  FOR EACH ROW EXECUTE FUNCTION "motions_guard"();

-- Who may vote is written while the motion opens, and never again.
CREATE FUNCTION "motion_seats_guard"() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'INSERT' AND EXISTS (SELECT 1 FROM "motions" WHERE "id" = NEW."motion_id" AND "status" = 'draft') THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' AND NOT EXISTS (SELECT 1 FROM "motions" WHERE "id" = OLD."motion_id") THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'who may vote on a motion is fixed when it opens'
    USING ERRCODE = 'integrity_constraint_violation';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "motion_seats_fixed"
  BEFORE INSERT OR UPDATE OR DELETE ON "motion_seats"
  FOR EACH ROW EXECUTE FUNCTION "motion_seats_guard"();

-- A vote is cast while the motion is open and never changed. A roll call keeps the choice;
-- an anonymous motion refuses to store one, whoever writes the row.
CREATE FUNCTION "motion_votes_guard"() RETURNS trigger AS $$
DECLARE
  secret boolean;
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT m."anonymous" INTO secret
      FROM "motion_seats" s JOIN "motions" m ON m."id" = s."motion_id"
     WHERE s."id" = NEW."seat_id" AND m."status" = 'open';
    IF secret IS NULL THEN
      RAISE EXCEPTION 'a vote is cast while the motion is open' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF secret <> (NEW."choice" IS NULL) THEN
      RAISE EXCEPTION 'a roll call keeps how a unit voted, and an anonymous motion never does'
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' AND NOT EXISTS (SELECT 1 FROM "motion_seats" WHERE "id" = OLD."seat_id") THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'a vote that was cast cannot be changed or taken back'
    USING ERRCODE = 'integrity_constraint_violation';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "motion_votes_only_while_open"
  BEFORE INSERT OR UPDATE OR DELETE ON "motion_votes"
  FOR EACH ROW EXECUTE FUNCTION "motion_votes_guard"();
