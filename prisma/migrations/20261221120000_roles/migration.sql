-- Phase B7. An admin had one of three fixed roles (the type "AdminRole") and at most one
-- building, both on its row. From here on an admin account has a role in each building it
-- belongs to (admin_memberships), a role is a set of permissions (src/lib/permissions.ts),
-- and a system admin can define more of them (roles). The three roles there were are built
-- into the code under the same three keys, and this migration gives every account exactly
-- the one it had, in the building it had it in:
--
--   system_admin  ->  admins.is_system_admin = true, and no membership: it belongs to no building
--   tenant_rep    ->  a membership in its building with built_in = 'tenant_rep'
--   mgmt_rep      ->  a membership in its building with built_in = 'mgmt_rep'
--
-- The email settings an admin had (forwarded posts, the sections chosen, the weekly digest)
-- were for its one building, and move to its membership there.
--
-- All of it is one statement: it happens completely or not at all, whatever runs this file.
-- It stops before changing anything, naming the rows by id, if it finds an account it
-- cannot map: a tenant rep or a management rep with no building, or a system admin that has
-- one. Addresses are left out of the message on purpose: the migration tool prints it and
-- stores it in _prisma_migrations.
--
-- A post or a comment an admin wrote was shown with the role on that admin's row. A role can
-- now be changed or taken away, so each is signed from here on with the role its author had
-- when it was written (author_role, and author_side for the side that role was on). The
-- posts and comments that exist are signed with the role their author has now, which is the
-- role it had then: before this migration nothing could change a role. Nothing else of a
-- post or a comment is touched.
--
-- What it does not rewrite: a sent report, a mark on one, an entry of the audit log. Each
-- names a role as text, 'tenant_rep', 'mgmt_rep' or 'system_admin', and the code keeps
-- reading and writing a built-in role under exactly those keys. reports.sender_role held
-- the same three words as values of "AdminRole"; its type becomes text so that the type can
-- go, and every row keeps the word it had.
--
-- Needs PostgreSQL 13 or newer, for gen_random_uuid().
DO $migration$
DECLARE
  without_building text;
  with_building text;
  expected bigint;
  mapped bigint;
BEGIN
  -- No account is written while the accounts are checked and mapped.
  LOCK TABLE "admins" IN ACCESS EXCLUSIVE MODE;

  SELECT string_agg("id", ', ' ORDER BY "id") INTO without_building
    FROM "admins" WHERE "role" <> 'system_admin' AND "building_id" IS NULL;
  SELECT string_agg("id", ', ' ORDER BY "id") INTO with_building
    FROM "admins" WHERE "role" = 'system_admin' AND "building_id" IS NOT NULL;

  IF without_building IS NOT NULL OR with_building IS NOT NULL THEN
    RAISE EXCEPTION 'Admin accounts were not changed: some cannot be given the role they have. Tenant reps or management reps with no building: %. System admins that belong to a building: %.',
      coalesce(without_building, 'none'), coalesce(with_building, 'none')
      USING HINT = 'A tenant rep or a management rep has its role in one building: give the account a building or delete it. A system admin belongs to no building: set its building_id to NULL (it is then no longer sent that building''s forwarded posts or digest). Then apply this migration again.';
  END IF;

  -- CreateEnum
  CREATE TYPE "RoleSide" AS ENUM ('tenant', 'management');

  -- CreateTable
  CREATE TABLE "roles" (
      "id" TEXT NOT NULL,
      "name" TEXT NOT NULL,
      "side" "RoleSide" NOT NULL,
      "permissions" TEXT[],
      "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updated_at" TIMESTAMP(3) NOT NULL,

      CONSTRAINT "roles_pkey" PRIMARY KEY ("id")
  );

  -- CreateTable
  CREATE TABLE "admin_memberships" (
      "id" TEXT NOT NULL,
      "admin_id" TEXT NOT NULL,
      "building_id" TEXT NOT NULL,
      "built_in" TEXT,
      "role_id" TEXT,
      "auto_forward_posts" BOOLEAN NOT NULL DEFAULT false,
      "auto_forward_sections" JSONB NOT NULL DEFAULT '[]',
      "notify_digest" BOOLEAN NOT NULL DEFAULT false,
      "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

      CONSTRAINT "admin_memberships_pkey" PRIMARY KEY ("id")
  );

  -- CreateIndex
  CREATE UNIQUE INDEX "roles_name_key" ON "roles"("name");

  -- CreateIndex
  CREATE INDEX "admin_memberships_building_id_idx" ON "admin_memberships"("building_id");

  -- CreateIndex
  CREATE UNIQUE INDEX "admin_memberships_admin_id_building_id_key" ON "admin_memberships"("admin_id", "building_id");

  -- AddForeignKey
  ALTER TABLE "admin_memberships" ADD CONSTRAINT "admin_memberships_admin_id_fkey" FOREIGN KEY ("admin_id") REFERENCES "admins"("id") ON DELETE CASCADE ON UPDATE CASCADE;

  -- AddForeignKey. A building that is deleted takes its memberships with it, where it used
  -- to set admins.building_id to NULL: either way the account has no role there any more.
  ALTER TABLE "admin_memberships" ADD CONSTRAINT "admin_memberships_building_id_fkey" FOREIGN KEY ("building_id") REFERENCES "buildings"("id") ON DELETE CASCADE ON UPDATE CASCADE;

  -- AddForeignKey. RESTRICT: a role somebody holds cannot be deleted.
  ALTER TABLE "admin_memberships" ADD CONSTRAINT "admin_memberships_role_id_fkey" FOREIGN KEY ("role_id") REFERENCES "roles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

  -- The mapping. The account has had its role since it was created.
  INSERT INTO "admin_memberships" ("id", "admin_id", "building_id", "built_in", "auto_forward_posts", "auto_forward_sections", "notify_digest", "created_at")
  SELECT gen_random_uuid()::text, "id", "building_id", "role"::text, "auto_forward_posts", "auto_forward_sections", "notify_digest", "created_at"
    FROM "admins"
   WHERE "role" <> 'system_admin';

  ALTER TABLE "admins" ADD COLUMN "is_system_admin" BOOLEAN NOT NULL DEFAULT false;
  UPDATE "admins" SET "is_system_admin" = true WHERE "role" = 'system_admin';

  -- Every account is now a system admin or has the one role it had, and none is both.
  SELECT count(*) INTO expected FROM "admins";
  SELECT count(*) INTO mapped
    FROM "admins" a
   WHERE (a."is_system_admin" AND a."role" = 'system_admin' AND NOT EXISTS (SELECT 1 FROM "admin_memberships" m WHERE m."admin_id" = a."id"))
      OR (NOT a."is_system_admin" AND a."role" <> 'system_admin'
          AND (SELECT count(*) FROM "admin_memberships" m WHERE m."admin_id" = a."id") = 1
          AND EXISTS (SELECT 1 FROM "admin_memberships" m WHERE m."admin_id" = a."id" AND m."building_id" = a."building_id" AND m."built_in" = a."role"::text));
  IF mapped <> expected THEN
    RAISE EXCEPTION 'Admin accounts were not changed: % of % accounts came out with the role they had.', mapped, expected;
  END IF;

  -- What an admin wrote is signed with the role it had. A post or a comment whose author's
  -- row is gone (admin_id is NULL) stays unsigned, as it was shown without a role before.
  ALTER TABLE "posts" ADD COLUMN "author_role" TEXT, ADD COLUMN "author_side" "RoleSide";
  ALTER TABLE "comments" ADD COLUMN "author_role" TEXT, ADD COLUMN "author_side" "RoleSide";
  UPDATE "posts" p
     SET "author_role" = a."role"::text,
         "author_side" = (CASE WHEN a."role" = 'mgmt_rep' THEN 'management' ELSE 'tenant' END)::"RoleSide"
    FROM "admins" a
   WHERE p."admin_id" = a."id";
  UPDATE "comments" c
     SET "author_role" = a."role"::text,
         "author_side" = (CASE WHEN a."role" = 'mgmt_rep' THEN 'management' ELSE 'tenant' END)::"RoleSide"
    FROM "admins" a
   WHERE c."admin_id" = a."id";

  -- What an admin's row no longer holds.
  ALTER TABLE "admins" DROP CONSTRAINT "admins_building_id_fkey";
  ALTER TABLE "admins"
    DROP COLUMN "role",
    DROP COLUMN "building_id",
    DROP COLUMN "auto_forward_posts",
    DROP COLUMN "auto_forward_sections",
    DROP COLUMN "notify_digest";

  -- The same three words, as text. No row of reports is updated: the trigger that guards a
  -- sent report is for UPDATE and does not fire, and has nothing to object to.
  ALTER TABLE "reports" ALTER COLUMN "sender_role" TYPE TEXT USING "sender_role"::text;

  -- DropEnum
  DROP TYPE "AdminRole";

  -- Prisma has no syntax for what follows, so it exists only here (see the comments on the
  -- models in schema.prisma).

  -- A membership names a built-in role or points at a defined one: one of the two, never
  -- both, never neither. The built-in roles an account can have in a building are these two;
  -- a later phase that adds one adds it here in a migration of its own.
  ALTER TABLE "admin_memberships" ADD CONSTRAINT "admin_memberships_one_role" CHECK (("built_in" IS NULL) <> ("role_id" IS NULL));
  ALTER TABLE "admin_memberships" ADD CONSTRAINT "admin_memberships_built_in" CHECK ("built_in" IN ('tenant_rep', 'mgmt_rep'));

  -- THE WALL, in the database. A role on the management side holds what permissionsFor()
  -- in src/lib/permissions.ts allows that side, and nothing else: today, to comment. The
  -- application refuses anything else first; this refuses it whoever writes the row. A
  -- permission added later is refused on the management side until a migration adds it here.
  ALTER TABLE "roles" ADD CONSTRAINT "roles_management_side" CHECK ("side" <> 'management' OR ("permissions" IS NOT NULL AND "permissions" <@ ARRAY['comment']::text[]));

  -- A role's name is written into records that outlive it (the audit log, a sent report),
  -- next to the keys of the built-in roles. A name that could be read as such a key, or as
  -- any code, is refused, so the two can never be mistaken for each other.
  ALTER TABLE "roles" ADD CONSTRAINT "roles_name_not_a_code" CHECK ("name" !~ '^[a-z0-9_]*$');

  -- A role never changes sides: whoever holds it would cross the wall with it.
  CREATE FUNCTION "roles_refuse_change_of_side"() RETURNS trigger AS $$
  BEGIN
    IF NEW."side" IS DISTINCT FROM OLD."side" THEN
      RAISE EXCEPTION 'a role stays on the side it was defined on: define another role instead'
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    RETURN NEW;
  END;
  $$ LANGUAGE plpgsql;

  CREATE TRIGGER "roles_keep_their_side"
    BEFORE UPDATE ON "roles"
    FOR EACH ROW EXECUTE FUNCTION "roles_refuse_change_of_side"();
END $migration$;
