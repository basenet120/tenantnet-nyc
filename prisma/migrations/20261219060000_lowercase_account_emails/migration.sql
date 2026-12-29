-- Sign-in lowercases the address it is given, but registration and settings stored it as
-- typed, so an account saved as "Maria@Example.com" could not sign in by email. From here on
-- every account email is stored in lowercase, a unit's email is unique (an admin's already
-- was), and the database refuses anything else.
--
-- All of it is one statement: it happens completely or not at all, whatever runs this file.
-- If two units, or two admins, would end up with the same address, it stops before changing
-- anything and names those rows by id. Addresses are left out of the message on purpose:
-- the migration tool prints it and stores it in _prisma_migrations.
DO $$
DECLARE
  unit_collisions text;
  admin_collisions text;
BEGIN
  -- No account is written while the addresses are checked and changed.
  LOCK TABLE "units", "admins" IN SHARE ROW EXCLUSIVE MODE;

  SELECT string_agg('(' || ids || ')', ', ' ORDER BY ids)
    INTO unit_collisions
    FROM (
      SELECT string_agg("id", ', ' ORDER BY "id") AS ids
        FROM "units"
       WHERE "email" IS NOT NULL
       GROUP BY lower("email")
      HAVING count(*) > 1
    ) AS shared;

  SELECT string_agg('(' || ids || ')', ', ' ORDER BY ids)
    INTO admin_collisions
    FROM (
      SELECT string_agg("id", ', ' ORDER BY "id") AS ids
        FROM "admins"
       GROUP BY lower("email")
      HAVING count(*) > 1
    ) AS shared;

  IF unit_collisions IS NOT NULL OR admin_collisions IS NOT NULL THEN
    RAISE EXCEPTION 'Account emails were not changed: some accounts share an address once letter case is ignored. Units: %. Admins: %.',
      coalesce(unit_collisions, 'none'), coalesce(admin_collisions, 'none')
      USING HINT = 'Give every row in a group its own address (a unit''s email may also be set to NULL), then apply this migration again.';
  END IF;

  UPDATE "units" SET "email" = lower("email") WHERE "email" <> lower("email");
  UPDATE "admins" SET "email" = lower("email") WHERE "email" <> lower("email");

  -- CreateIndex
  CREATE UNIQUE INDEX "units_email_key" ON "units"("email");

  -- Prisma has no syntax for these, so they exist only here. A NULL email passes.
  ALTER TABLE "units" ADD CONSTRAINT "units_email_lowercase" CHECK ("email" = lower("email"));
  ALTER TABLE "admins" ADD CONSTRAINT "admins_email_lowercase" CHECK ("email" = lower("email"));
END $$;
