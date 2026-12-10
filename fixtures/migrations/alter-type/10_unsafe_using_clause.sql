-- id: alter-type/using-clause
-- expect: unsafe
-- rule: alter-column-type
-- table: orders
-- description: A USING expression forces every row to be recomputed.
-- @migration
ALTER TABLE orders ALTER COLUMN status TYPE text USING lower(status);
