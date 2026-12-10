-- id: alter-type/numeric-scale-change
-- expect: unsafe
-- rule: alter-column-type
-- table: orders
-- description: Changing numeric scale rewrites.
-- @migration
ALTER TABLE orders ALTER COLUMN discount TYPE numeric(12,4);
