-- Post visibility grows from two levels to four:
--
--   building    every unit and every admin of the building   (was "public")
--   admin_only  the author and the tenant side's admins       (was "private")
--   units       the author and the units the author names     (new)
--   draft       the author alone, until it is posted          (new)
--
-- Every existing post keeps exactly the readers it had: a "public" post becomes "building"
-- and a "private" post becomes "admin_only". Renaming a value changes its name and nothing
-- else, so no row of "posts" is rewritten, none can be missed, and there is nothing to
-- guess. The file runs as one batch: if any statement fails, none of it has happened.
ALTER TYPE "PostVisibility" RENAME VALUE 'public' TO 'building';
ALTER TYPE "PostVisibility" RENAME VALUE 'private' TO 'admin_only';
ALTER TYPE "PostVisibility" ADD VALUE 'units';
ALTER TYPE "PostVisibility" ADD VALUE 'draft';

-- The column's default follows the rename by itself; said again so that it can be read here.
ALTER TABLE "posts" ALTER COLUMN "visibility" SET DEFAULT 'building';

-- The units a post with visibility "units" is addressed to. A new, empty table.
-- CreateTable
CREATE TABLE "post_recipients" (
    "id" TEXT NOT NULL,
    "post_id" TEXT NOT NULL,
    "unit_id" TEXT NOT NULL,

    CONSTRAINT "post_recipients_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "post_recipients_unit_id_idx" ON "post_recipients"("unit_id");

-- CreateIndex
CREATE UNIQUE INDEX "post_recipients_post_id_unit_id_key" ON "post_recipients"("post_id", "unit_id");

-- AddForeignKey
ALTER TABLE "post_recipients" ADD CONSTRAINT "post_recipients_post_id_fkey" FOREIGN KEY ("post_id") REFERENCES "posts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "post_recipients" ADD CONSTRAINT "post_recipients_unit_id_fkey" FOREIGN KEY ("unit_id") REFERENCES "units"("id") ON DELETE CASCADE ON UPDATE CASCADE;
