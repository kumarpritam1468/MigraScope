-- id: alter-type/timestamp-to-date
-- expect: unsafe
-- rule: alter-column-type
-- table: orders
-- description: Changing to a different representation rewrites the table.
-- @migration
ALTER TABLE orders ALTER COLUMN placed_at TYPE date;
