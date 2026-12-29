-- Phase B11: mutual-aid sections, the skills directory and the list of local resources.
-- Adds one column and two tables. No existing row is changed: every section that exists
-- stays as it is ("mutual_aid" is false for all of them).
-- AlterTable
ALTER TABLE "sections" ADD COLUMN     "mutual_aid" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "skill_listings" (
    "id" TEXT NOT NULL,
    "building_id" TEXT NOT NULL,
    "unit_id" TEXT NOT NULL,
    "owner_since" TIMESTAMP(3) NOT NULL,
    "skills" TEXT[],
    "note" TEXT NOT NULL DEFAULT '',
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "skill_listings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "local_resources" (
    "id" TEXT NOT NULL,
    "building_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "phone" TEXT,
    "address" TEXT,
    "url" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "local_resources_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "skill_listings_unit_id_key" ON "skill_listings"("unit_id");

-- CreateIndex
CREATE INDEX "skill_listings_building_id_idx" ON "skill_listings"("building_id");

-- CreateIndex
CREATE INDEX "local_resources_building_id_idx" ON "local_resources"("building_id");

-- AddForeignKey
ALTER TABLE "skill_listings" ADD CONSTRAINT "skill_listings_building_id_fkey" FOREIGN KEY ("building_id") REFERENCES "buildings"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "skill_listings" ADD CONSTRAINT "skill_listings_unit_id_fkey" FOREIGN KEY ("unit_id") REFERENCES "units"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "local_resources" ADD CONSTRAINT "local_resources_building_id_fkey" FOREIGN KEY ("building_id") REFERENCES "buildings"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- A mutual-aid section is always tenant-only and never issue-tracking. Prisma cannot
-- express a CHECK constraint, so it is written here by hand. Every existing section passes:
-- "mutual_aid" is false on all of them.
ALTER TABLE "sections" ADD CONSTRAINT "sections_mutual_aid_kind"
  CHECK (NOT "mutual_aid" OR ("tenant_only" AND NOT "has_issue_tracking"));
