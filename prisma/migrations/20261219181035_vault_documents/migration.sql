-- The document vault: one row for each file kept in the private Blob store. A new type and a
-- new, empty table: this migration reads and changes no existing row.
--
-- No foreign keys on purpose. A row is the only record that a file is in the store, so a
-- cascade must never remove one: the application deletes the file first, then the row.

-- CreateEnum
CREATE TYPE "VaultAudience" AS ENUM ('reps', 'tenants', 'everyone');

-- CreateTable
CREATE TABLE "vault_documents" (
    "id" TEXT NOT NULL,
    "building_id" TEXT NOT NULL,
    "unit_id" TEXT,
    "owner_since" TIMESTAMP(3),
    "audience" "VaultAudience",
    "title" TEXT NOT NULL,
    "content_type" TEXT NOT NULL,
    "size_bytes" INTEGER NOT NULL,
    "pathname" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "stored_at" TIMESTAMP(3),
    "removed_at" TIMESTAMP(3),

    CONSTRAINT "vault_documents_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "vault_documents_pathname_key" ON "vault_documents"("pathname");

-- CreateIndex
CREATE INDEX "vault_documents_building_id_unit_id_idx" ON "vault_documents"("building_id", "unit_id");

-- A document is a unit's own or the building's, never both and never neither. A unit's has
-- the unit and the moment its account began, and no audience: it is for that unit alone. A
-- building's has an audience and no unit. Prisma cannot express a CHECK constraint, so it
-- exists only here (see the comment on the model in schema.prisma).
ALTER TABLE "vault_documents" ADD CONSTRAINT "vault_documents_owner" CHECK (
  ("unit_id" IS NOT NULL AND "owner_since" IS NOT NULL AND "audience" IS NULL)
  OR ("unit_id" IS NULL AND "owner_since" IS NULL AND "audience" IS NOT NULL)
);
