-- 20260413120000_multi_building_roles meant to make unit labels and section slugs unique
-- per building instead of globally. It dropped the old rules with DROP CONSTRAINT, but the
-- first migration had created them as unique indexes, so nothing was dropped and a second
-- building could not reuse a label such as "1A" or a slug such as "maintenance".
-- IF EXISTS keeps this safe on a database where the indexes were already removed by hand.
DROP INDEX IF EXISTS "units_label_key";
DROP INDEX IF EXISTS "sections_slug_key";
