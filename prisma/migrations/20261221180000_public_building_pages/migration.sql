-- Phase B12: public building pages. Adds one empty column and its unique index. No existing
-- row is changed: every building has no public page until someone in it opens one.
-- AlterTable
ALTER TABLE "buildings" ADD COLUMN     "public_slug" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "buildings_public_slug_key" ON "buildings"("public_slug");
