-- A section can be for the tenant side only: a management rep is then shown neither the
-- section nor anything in it. Every existing section stays as it is, open to management,
-- until a tenant rep says otherwise: this migration changes no row.
-- AlterTable
ALTER TABLE "sections" ADD COLUMN "tenant_only" BOOLEAN NOT NULL DEFAULT false;
