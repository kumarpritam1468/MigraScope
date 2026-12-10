-- id: alter-type/numeric-widen
-- expect: safe
-- table: orders
-- description: numeric(10,2) -> numeric(12,2) keeps the scale, so no rewrite.
-- @migration
SET lock_timeout = '2s';
ALTER TABLE orders ALTER COLUMN discount TYPE numeric(12,2);
